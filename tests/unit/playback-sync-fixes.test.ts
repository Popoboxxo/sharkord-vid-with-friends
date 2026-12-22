/**
 * Tests for the playback/sync audit fixes.
 *
 * Covers:
 * - delay-neutral audio lag estimation (the old measurement read the applied
 *   `adelay` back as "drift" and ratcheted the delay upwards)
 * - corrected delay sign, clamping and step limiting
 * - progressive buffer readiness for small files (short clips)
 * - mode-aware base audio delay
 */
import { describe, it, expect, beforeEach } from "bun:test";
import {
  createStreamSyncContext,
  estimateAudioLagMs,
  correctedDelayMs,
  collectDriftSample,
  type StreamSyncContext,
} from "../../src/services/streaming-sync";
import {
  adaptiveAudioDelayMsByChannel,
  getAdaptiveAudioDelayMs,
  getDefaultAudioDelayMs,
  DEFAULT_COPY_AUDIO_DELAY_MS,
  DEFAULT_FULL_DOWNLOAD_AUDIO_DELAY_MS,
  DEFAULT_PROGRESSIVE_AUDIO_DELAY_MS,
  MAX_AUDIO_DELAY_MS,
  MIN_AUDIO_DELAY_MS,
} from "../../src/services/streaming-state";
import { isInitialBufferReady } from "../../src/stream/ffmpeg";

const channelId = 7;

const logger = {
  log: () => {},
  debug: () => {},
  error: () => {},
};

const makeSync = (delayMs: number): StreamSyncContext =>
  createStreamSyncContext(channelId, false, delayMs);

/**
 * Feed one progress sample per track.
 *
 * `videoInitMs` is how long the video pipeline needs before its first packet
 * (libx264 ~600ms, copy ~0). ffmpeg's time= is the output timestamp, so with
 * adelay=d the audio pipeline reports content+d and reaches the consumer d ms
 * after content 0 was produced.
 */
const feedSample = (
  sync: StreamSyncContext,
  contentSeconds: number,
  startMs: number,
  videoInitMs: number
): void => {
  const delayMs = sync.audioSyncDelayMs;
  sync.videoProgressSeconds = contentSeconds;
  sync.videoProgressUpdatedAtMs = startMs + videoInitMs + contentSeconds * 1000;
  sync.audioProgressSeconds = contentSeconds + delayMs / 1000;
  sync.audioProgressUpdatedAtMs = startMs + contentSeconds * 1000 + delayMs;
};

describe("estimateAudioLagMs — delay-neutral measurement", () => {
  it("reports the delay minus the video encoder init as audio lag", () => {
    const sync = makeSync(650);
    const start = 1_000_000;
    // libx264 needs ~600ms before its first packet; adelay shifts audio by 650.
    feedSample(sync, 5.0, start, 600);

    expect(estimateAudioLagMs(sync)).toBe(50);
  });

  it("measures the residual lag for every delay value without feeding the delay back", () => {
    const start = 1_000_000;
    for (const delay of [0, 60, 650, 1800]) {
      const sync = makeSync(delay);
      feedSample(sync, 3.0, start, 600);
      expect(estimateAudioLagMs(sync)).toBe(delay - 600);
    }
  });

  it("returns null until both tracks have reported progress", () => {
    const sync = makeSync(650);
    expect(estimateAudioLagMs(sync)).toBeNull();
    sync.videoProgressSeconds = 1;
    sync.videoProgressUpdatedAtMs = 1000;
    expect(estimateAudioLagMs(sync)).toBeNull();
  });
});

describe("correctedDelayMs — sign, clamp and step limit", () => {
  it("reduces the delay when audio lags (positive lag)", () => {
    expect(correctedDelayMs(650, 650)).toBeLessThan(650);
  });

  it("increases the delay when audio leads (negative lag)", () => {
    expect(correctedDelayMs(650, -200)).toBeGreaterThan(650);
  });

  it("never moves more than 220ms per stream", () => {
    expect(correctedDelayMs(650, 2000)).toBe(430);
    expect(correctedDelayMs(650, -2000)).toBe(870);
  });

  it("clamps into [MIN, MAX]", () => {
    expect(correctedDelayMs(10, 5000)).toBe(MIN_AUDIO_DELAY_MS);
    expect(correctedDelayMs(MAX_AUDIO_DELAY_MS, -5000)).toBe(MAX_AUDIO_DELAY_MS);
  });
});

describe("collectDriftSample — adapts downward instead of ratcheting", () => {
  beforeEach(() => {
    adaptiveAudioDelayMsByChannel.clear();
  });

  it("lowers the stored delay for the next stream when audio lags by the applied delay", () => {
    const sync = makeSync(650);
    const start = 2_000_000;
    // 10 consecutive one-second samples: copy mode (no video init), so the
    // full 650ms delay shows up as audio lag.
    for (let second = 1; second <= 10; second++) {
      feedSample(sync, second, start, 0);
      collectDriftSample({ logger } as never, sync);
    }

    expect(sync.driftAdapted).toBe(true);
    const stored = adaptiveAudioDelayMsByChannel.get(channelId);
    expect(stored).toBeDefined();
    expect(stored!).toBeLessThan(650);
    expect(stored!).toBeGreaterThanOrEqual(430);
  });

  it("keeps the delay when the measured lag is within tolerance", () => {
    const sync = makeSync(650);
    const start = 2_000_000;
    // Transcode mode: the 600ms libx264 init offsets the 650ms delay, leaving
    // a 50ms residual inside the tolerance.
    for (let second = 1; second <= 10; second++) {
      feedSample(sync, second, start, 650);
      collectDriftSample({ logger } as never, sync);
    }

    expect(sync.driftAdapted).toBe(true);
    expect(adaptiveAudioDelayMsByChannel.get(channelId)).toBeUndefined();
  });
});

describe("getDefaultAudioDelayMs — coupled to pipeline mode", () => {
  it("uses the libx264 constant for transcode full-download", () => {
    expect(getDefaultAudioDelayMs(true, "transcode")).toBe(DEFAULT_FULL_DOWNLOAD_AUDIO_DELAY_MS);
  });

  it("uses the small copy constant for copy full-download (no encoder init)", () => {
    expect(getDefaultAudioDelayMs(true, "copy")).toBe(DEFAULT_COPY_AUDIO_DELAY_MS);
    expect(DEFAULT_COPY_AUDIO_DELAY_MS).toBeLessThan(DEFAULT_FULL_DOWNLOAD_AUDIO_DELAY_MS);
  });

  it("uses the progressive constant when not in full-download mode", () => {
    expect(getDefaultAudioDelayMs(false, "transcode")).toBe(DEFAULT_PROGRESSIVE_AUDIO_DELAY_MS);
  });

  it("returns the mode-aware base delay in full-download mode from the per-channel accessor", () => {
    adaptiveAudioDelayMsByChannel.set(channelId, 900);
    expect(getAdaptiveAudioDelayMs(channelId, true, "copy")).toBe(DEFAULT_COPY_AUDIO_DELAY_MS);
    expect(getAdaptiveAudioDelayMs(channelId, false, "copy")).toBe(900);
  });
});

describe("isInitialBufferReady — short clips", () => {
  it("is ready for a finished small download (clip below the size threshold)", () => {
    expect(isInitialBufferReady(2_000_000, 10_000_000, 0)).toBe(true);
  });

  it("is not ready for a small partial file while the download still runs", () => {
    expect(isInitialBufferReady(2_000_000, 10_000_000, null)).toBe(false);
  });

  it("is ready once the buffer threshold is reached, download still running", () => {
    expect(isInitialBufferReady(10_000_000, 10_000_000, null)).toBe(true);
  });

  it("is never ready for an empty file", () => {
    expect(isInitialBufferReady(0, 10_000_000, 0)).toBe(false);
  });
});

describe("pause/resume freezes the ffmpeg pipelines (REQ-013)", () => {
  it("sends SIGSTOP on pause and SIGCONT on resume, before the producers resume", async () => {
    const { StreamManager } = await import("../../src/stream/stream-manager");
    const signals: string[] = [];
    const producerCalls: string[] = [];
    const fakeProcess = {
      process: { kill: (signal?: string) => signals.push(String(signal)) },
      kill: () => signals.push("helper-kill"),
      getLastPtsSeconds: () => 0,
    };
    const fakeProducer = {
      pause: () => producerCalls.push("pause"),
      resume: () => producerCalls.push("resume"),
      close: () => {},
    };
    const manager = new StreamManager();
    manager.setActive(1, {
      audioTransport: {} as never,
      videoTransport: {} as never,
      audioProducer: fakeProducer as never,
      videoProducer: fakeProducer as never,
      videoProcess: fakeProcess as never,
      audioProcess: fakeProcess as never,
      streamHandle: null,
      router: {} as never,
    });

    expect(manager.pauseChannelStream(1)).toBe(true);
    expect(signals).toEqual(["SIGSTOP", "SIGSTOP"]);

    expect(manager.resumeChannelStream(1)).toBe(true);
    expect(signals).toEqual(["SIGSTOP", "SIGSTOP", "SIGCONT", "SIGCONT"]);
    expect(producerCalls).toEqual(["pause", "pause", "resume", "resume"]);
  });
});
