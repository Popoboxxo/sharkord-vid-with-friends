/**
 * Stream track synchronisation helpers.
 *
 * Manages drift sampling, track readiness signalling,
 * and end-of-stream handling.
 */
import type { PluginContext } from "../utils/settings";
import type { SpawnedProcess } from "../stream/ffmpeg";
import { StreamManager } from "../stream/stream-manager";
import { SyncController } from "../sync/sync-controller";
import {
  adaptiveAudioDelayMsByChannel,
  computeTrimmedAverageMs,
  DRIFT_ADAPT_GAIN,
  DRIFT_ADAPT_MIN_MS,
  DRIFT_PAIR_MAX_AGE_MS,
  DRIFT_SAMPLE_MIN_COUNT,
  DRIFT_ADAPT_WINDOW_SECONDS,
  FIRST_CORRECTION_MAX_STEP_MS,
  MAX_DELAY_STEP_PER_STREAM_MS,
  MIN_AUDIO_DELAY_MS,
  MAX_AUDIO_DELAY_MS,
} from "./streaming-state";

export type StreamSyncContext = {
  channelId: number;
  fullDownloadMode: boolean;
  audioSyncDelayMs: number;
  resolveSyncStart: (() => void) | null;
  readyTrackCount: number;
  syncStartReleased: boolean;
  videoEnded: boolean;
  audioEnded: boolean;
  videoExitCode: number | null | undefined;
  audioExitCode: number | null | undefined;
  streamEndHandled: boolean;
  audioProgressSeconds: number | null;
  videoProgressSeconds: number | null;
  audioProgressUpdatedAtMs: number | null;
  videoProgressUpdatedAtMs: number | null;
  lastDriftSampleSecond: number;
  driftSamplesMs: number[];
  driftAdapted: boolean;
  ffmpegVideoProcRef: SpawnedProcess | null;
  ffmpegAudioProcRef: SpawnedProcess | null;
};

export function createStreamSyncContext(
  channelId: number,
  fullDownloadMode: boolean,
  audioSyncDelayMs: number
): StreamSyncContext {
  return {
    channelId,
    fullDownloadMode,
    audioSyncDelayMs,
    resolveSyncStart: null,
    readyTrackCount: 0,
    syncStartReleased: false,
    videoEnded: false,
    audioEnded: false,
    videoExitCode: undefined,
    audioExitCode: undefined,
    streamEndHandled: false,
    audioProgressSeconds: null,
    videoProgressSeconds: null,
    audioProgressUpdatedAtMs: null,
    videoProgressUpdatedAtMs: null,
    lastDriftSampleSecond: -1,
    driftSamplesMs: [],
    driftAdapted: false,
    ffmpegVideoProcRef: null,
    ffmpegAudioProcRef: null,
  };
}

/**
 * Wall-clock moment (epoch ms) at which a pipeline emitted content second 0.
 *
 * ffmpeg's `time=` is the *output* timestamp: an `adelay` shifts `time=` and
 * the wall clock by the same amount, so `updatedAt - progress*1000` is the
 * pipeline start and is therefore independent of the delay we applied. That
 * property is what makes this estimator usable for controlling the delay —
 * reading `time=` directly fed the applied delay back into the measurement and
 * ratcheted audio further behind on every stream.
 */
export const estimatePipelineStartMs = (
  progressSeconds: number | null,
  updatedAtMs: number | null
): number | null => {
  if (progressSeconds === null || updatedAtMs === null) return null;
  if (!Number.isFinite(progressSeconds) || !Number.isFinite(updatedAtMs)) return null;
  return updatedAtMs - progressSeconds * 1000;
};

/**
 * Audio lag in milliseconds relative to video, as the consumer sees it.
 *
 * Positive: audio content reaches the consumer later than video (audio lags,
 * the delay has to shrink). Negative: audio leads (the delay has to grow).
 */
export const estimateAudioLagMs = (sync: StreamSyncContext): number | null => {
  const audioStart = estimatePipelineStartMs(sync.audioProgressSeconds, sync.audioProgressUpdatedAtMs);
  const videoStart = estimatePipelineStartMs(sync.videoProgressSeconds, sync.videoProgressUpdatedAtMs);
  if (audioStart === null || videoStart === null) return null;
  // The audio output is shifted by the adelay we asked for; adding it back
  // gives the moment audio content 0 actually reaches the consumer.
  return Math.round(audioStart + sync.audioSyncDelayMs - videoStart);
};

/**
 * Turn a measured audio lag into the delay the next stream should use.
 * Lag positive (audio late) => smaller delay; lag negative (audio early) =>
 * larger delay. The first correction may jump (a start offset of seconds is
 * not reachable in 220 ms steps), later ones are step-limited.
 */
export const correctedDelayMs = (currentDelayMs: number, lagMs: number): number => {
  const target = Math.round(currentDelayMs - lagMs * DRIFT_ADAPT_GAIN);
  const stepLimit = currentDelayMs === 0 ? FIRST_CORRECTION_MAX_STEP_MS : MAX_DELAY_STEP_PER_STREAM_MS;
  const stepLimited = Math.max(
    currentDelayMs - stepLimit,
    Math.min(currentDelayMs + stepLimit, target)
  );
  return Math.max(MIN_AUDIO_DELAY_MS, Math.min(MAX_AUDIO_DELAY_MS, stepLimited));
};

export const collectDriftSample = (ctx: PluginContext, sync: StreamSyncContext): void => {
  if (sync.driftAdapted) return;
  if (sync.audioProgressSeconds === null || sync.videoProgressSeconds === null) return;
  if (sync.audioProgressUpdatedAtMs === null || sync.videoProgressUpdatedAtMs === null) return;

  const pairAgeMs = Math.abs(sync.audioProgressUpdatedAtMs - sync.videoProgressUpdatedAtMs);
  if (pairAgeMs > DRIFT_PAIR_MAX_AGE_MS) return;

  const progressFloor = Math.min(sync.audioProgressSeconds, sync.videoProgressSeconds);
  if (progressFloor <= 0 || progressFloor > DRIFT_ADAPT_WINDOW_SECONDS) return;

  const sampleSecond = Math.floor(progressFloor);
  if (sampleSecond <= sync.lastDriftSampleSecond) return;
  sync.lastDriftSampleSecond = sampleSecond;

  const lagMs = estimateAudioLagMs(sync);
  if (lagMs === null || Math.abs(lagMs) > 2000) return;
  sync.driftSamplesMs.push(lagMs);

  if (sync.driftSamplesMs.length >= DRIFT_SAMPLE_MIN_COUNT) {
    const avgLagMs = computeTrimmedAverageMs(sync.driftSamplesMs);
    sync.driftAdapted = true;
    if (Math.abs(avgLagMs) < DRIFT_ADAPT_MIN_MS) {
      ctx.logger.debug(
        `[stream:${sync.channelId}] [SYNC] Audio lag avg=${Math.round(avgLagMs)}ms over ${sync.driftSamplesMs.length} samples — within tolerance, delay stays ${sync.audioSyncDelayMs}ms`
      );
      return;
    }
    const adaptedDelay = correctedDelayMs(sync.audioSyncDelayMs, avgLagMs);
    adaptiveAudioDelayMsByChannel.set(sync.channelId, adaptedDelay);
    ctx.logger.debug(
      `[stream:${sync.channelId}] [SYNC] Audio lag avg=${Math.round(avgLagMs)}ms over ${sync.driftSamplesMs.length} samples; delay ${sync.audioSyncDelayMs}ms -> ${adaptedDelay}ms for the next stream`
    );
  }
};

export const markTrackReady = (ctx: PluginContext, sync: StreamSyncContext, track: "VIDEO" | "AUDIO"): void => {
  sync.readyTrackCount += 1;
  ctx.logger.log(`[stream:${sync.channelId}] [SYNC] ${track} ready (${sync.readyTrackCount}/2)`);
  if (!sync.syncStartReleased && sync.readyTrackCount >= 2) {
    sync.syncStartReleased = true;
    sync.resolveSyncStart?.();
    ctx.logger.log(`[stream:${sync.channelId}] [SYNC] Start signal released for video+audio`);
  }
};

/** How long the remaining track may keep playing after the first one ended. */
const TRACK_DRAIN_TIMEOUT_MS = 1500;

/** Exit codes that mean "stopped on purpose" or "normal end". */
const isCleanExit = (code: number | null | undefined): boolean => {
  if (code === undefined || code === null) return true;
  return code === 0 || code === 137 || code === 143 || code === 255;
};

export const handleTrackEnd = async (
  ctx: PluginContext,
  sync: StreamSyncContext,
  endedTrack: "video" | "audio",
  streamManager: StreamManager,
  syncController: SyncController,
  exitCode?: number | null
): Promise<void> => {
  if (endedTrack === "video") {
    sync.videoEnded = true;
    sync.videoExitCode = exitCode;
  } else {
    sync.audioEnded = true;
    sync.audioExitCode = exitCode;
  }

  if (sync.streamEndHandled) return;
  sync.streamEndHandled = true;

  if (!sync.driftAdapted && sync.driftSamplesMs.length > 0) {
    const avgLagMs = computeTrimmedAverageMs(sync.driftSamplesMs);
    if (Math.abs(avgLagMs) >= DRIFT_ADAPT_MIN_MS) {
      const adaptedDelay = correctedDelayMs(sync.audioSyncDelayMs, avgLagMs);
      adaptiveAudioDelayMsByChannel.set(sync.channelId, adaptedDelay);
      ctx.logger.debug(
        `[stream:${sync.channelId}] [SYNC] Final audio lag avg=${Math.round(avgLagMs)}ms over ${sync.driftSamplesMs.length} samples; delay ${sync.audioSyncDelayMs}ms -> ${adaptedDelay}ms`
      );
    }
  }

  if (endedTrack === "video" && !sync.audioEnded) {
    ctx.logger.error(`[stream:${sync.channelId}] Video ended before audio; forcing synchronized stop to avoid freeze/desync.`);
  }

  const crashed = !isCleanExit(exitCode);

  if (crashed) {
    try {
      if (!sync.videoEnded) sync.ffmpegVideoProcRef?.kill();
    } catch { /* */ }
    try {
      if (!sync.audioEnded) sync.ffmpegAudioProcRef?.kill();
    } catch { /* */ }
    // A crash is not a finished video: the watchdog retries the item at the
    // current position. Auto-advancing here would skip a video the viewer
    // never saw the end of.
    ctx.logger.error(
      `[stream:${sync.channelId}] Track crashed (${endedTrack} exit ${exitCode}); leaving retry to the watchdog`
    );
    return;
  }

  // Let the other track finish its last packets instead of cutting it off:
  // video and audio of a DASH source can differ by a second or two.
  const drainDeadline = Date.now() + TRACK_DRAIN_TIMEOUT_MS;
  while (!(sync.videoEnded && sync.audioEnded) && Date.now() < drainDeadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  try {
    if (!sync.videoEnded) sync.ffmpegVideoProcRef?.kill();
  } catch { /* */ }
  try {
    if (!sync.audioEnded) sync.ffmpegAudioProcRef?.kill();
  } catch { /* */ }

  ctx.logger.log(`[stream:${sync.channelId}] Track ended (${endedTrack}), checking auto-advance`);
  try {
    await syncController.onVideoEnded(sync.channelId);
  } catch (e) {
    ctx.logger.error(`[stream:${sync.channelId}] Error handling process exit:`, e);
  }
};
