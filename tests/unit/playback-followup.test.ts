/**
 * Tests for the follow-up fixes:
 * - completed-download cache (seek/live-volume restarts reuse the download)
 * - live volume apply gated on a cheap restart + cooldown
 * - end-of-stream drain: the second track may finish instead of being cut off
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  downloadCacheKey,
  cachedFilePath,
  rememberCompletedDownload,
  lookupCompletedDownload,
  hasCompletedDownload,
  clearDownloadCache,
} from "../../src/stream/download-cache";
import { SyncController } from "../../src/sync/sync-controller";
import { QueueManager } from "../../src/queue/queue-manager";
import { createStreamSyncContext, handleTrackEnd } from "../../src/services/streaming-sync";
import type { QueueItem } from "../../src/queue/types";

const makeItem = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: overrides.id ?? crypto.randomUUID(),
  query: overrides.query ?? "https://youtube.com/watch?v=abcdefghijk",
  title: overrides.title ?? "Test Video",
  youtubeUrl: overrides.youtubeUrl ?? "https://youtube.com/watch?v=abcdefghijk",
  streamUrl: overrides.streamUrl ?? "https://stream.example.com/test",
  audioUrl: overrides.audioUrl ?? "https://audio.example.com/test",
  duration: overrides.duration ?? 120,
  thumbnail: overrides.thumbnail ?? "",
  addedBy: overrides.addedBy ?? 1,
  addedAt: overrides.addedAt ?? Date.now(),
});

describe("download cache", () => {
  let home: string;
  let originalHome: string | undefined;

  beforeEach(() => {
    originalHome = process.env.HOME;
    home = mkdtempSync(path.join(tmpdir(), "vid-cache-"));
    process.env.HOME = home;
    clearDownloadCache();
  });

  afterEach(() => {
    clearDownloadCache();
    process.env.HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("keys by track, video id and format", () => {
    expect(downloadCacheKey("video", "abcdefghijk", undefined)).toBe("video:abcdefghijk:auto");
    expect(downloadCacheKey("video", "abcdefghijk", "137")).toBe("video:abcdefghijk:137");
    expect(downloadCacheKey("audio", "abcdefghijk", "251")).toBe("audio:abcdefghijk:251");
  });

  it("moves a finished download to the cache path and finds it again", () => {
    const temp = path.join(home, "temp-video-abcdefghijk-1.mp4");
    writeFileSync(temp, "data");
    const key = downloadCacheKey("video", "abcdefghijk", "137");
    const target = cachedFilePath("video", "abcdefghijk", "137", "mp4");

    expect(rememberCompletedDownload(key, temp, target)).toBe(true);
    expect(existsSync(temp)).toBe(false);
    expect(lookupCompletedDownload(key)).toBe(target);
    expect(hasCompletedDownload(key)).toBe(true);
  });

  it("returns null for an unknown key and after clearing", () => {
    expect(lookupCompletedDownload("video:nope:auto")).toBeNull();
    const temp = path.join(home, "temp-audio-abcdefghijk-2.webm");
    writeFileSync(temp, "data");
    const key = downloadCacheKey("audio", "abcdefghijk", "251");
    rememberCompletedDownload(key, temp, cachedFilePath("audio", "abcdefghijk", "251", "webm"));
    expect(hasCompletedDownload(key)).toBe(true);

    clearDownloadCache();
    expect(hasCompletedDownload(key)).toBe(false);
  });

  it("fails without throwing when the source file is gone", () => {
    const key = downloadCacheKey("video", "abcdefghijk", undefined);
    expect(rememberCompletedDownload(key, path.join(home, "missing.mp4"), cachedFilePath("video", "abcdefghijk", undefined, "mp4"))).toBe(false);
  });
});

describe("applyVolumeLive", () => {
  const channelId = 5;

  const setup = () => {
    const queue = new QueueManager();
    const started: Array<{ channelId: number; seconds: number }> = [];
    const controller = new SyncController(queue, async () => {});
    controller.setSeekHandler((ch, seconds) => started.push({ channelId: ch, seconds }));
    queue.add(channelId, makeItem());
    controller.setPlaying(channelId, true);
    controller.setPosition(channelId, 42);
    return { controller, started };
  };

  it("restarts the pipeline at the current position when the restart is cheap", () => {
    const { controller, started } = setup();
    controller.setRestartCheapCheck(() => true);

    expect(controller.applyVolumeLive(channelId)).toBe(true);
    expect(started).toEqual([{ channelId, seconds: 42 }]);
  });

  it("does nothing when the download is not cached", () => {
    const { controller, started } = setup();
    controller.setRestartCheapCheck(() => false);

    expect(controller.applyVolumeLive(channelId)).toBe(false);
    expect(started.length).toBe(0);
  });

  it("does nothing while paused, idle, or within the cooldown", () => {
    const { controller, started } = setup();
    controller.setRestartCheapCheck(() => true);

    controller.setPaused(channelId, true);
    expect(controller.applyVolumeLive(channelId)).toBe(false);
    controller.setPaused(channelId, false);

    expect(controller.applyVolumeLive(channelId)).toBe(true);
    // Second call immediately after is throttled.
    expect(controller.applyVolumeLive(channelId)).toBe(false);
    expect(started.length).toBe(1);
  });
});

describe("end-of-stream drain", () => {
  it("lets the second track finish instead of killing it, and advances once", async () => {
    const channelId = 9;
    const queue = new QueueManager();
    queue.add(channelId, makeItem());
    const controller = new SyncController(queue, async () => {});
    controller.setPlaying(channelId, true);
    let stops = 0;
    controller.setStopHandler(() => { stops += 1; });

    const sync = createStreamSyncContext(channelId, false, 650);
    let videoKills = 0;
    let audioKills = 0;
    sync.ffmpegVideoProcRef = { process: {} as never, kill: () => { videoKills += 1; }, getLastPtsSeconds: () => 0 };
    sync.ffmpegAudioProcRef = { process: {} as never, kill: () => { audioKills += 1; }, getLastPtsSeconds: () => 0 };

    const logger = { log: () => {}, debug: () => {}, error: () => {} };
    const ctx = { logger } as never;
    const streamManager = {} as never;

    const first = handleTrackEnd(ctx, sync, "video", streamManager, controller, 0);
    // Audio finishes 100ms later on its own.
    setTimeout(() => {
      void handleTrackEnd(ctx, sync, "audio", streamManager, controller, 0);
    }, 100);
    await first;

    expect(videoKills).toBe(0);
    expect(audioKills).toBe(0);
    expect(sync.audioEnded).toBe(true);
    expect(stops).toBe(1);
  });

  it("kills the remaining track after the drain timeout", async () => {
    const channelId = 10;
    const queue = new QueueManager();
    queue.add(channelId, makeItem());
    const controller = new SyncController(queue, async () => {});
    controller.setPlaying(channelId, true);

    const sync = createStreamSyncContext(channelId, false, 650);
    let audioKills = 0;
    sync.ffmpegAudioProcRef = { process: {} as never, kill: () => { audioKills += 1; }, getLastPtsSeconds: () => 0 };

    const ctx = { logger: { log: () => {}, debug: () => {}, error: () => {} } } as never;
    await handleTrackEnd(ctx, sync, "video", {} as never, controller, 0);

    expect(audioKills).toBe(1);
  });
});
