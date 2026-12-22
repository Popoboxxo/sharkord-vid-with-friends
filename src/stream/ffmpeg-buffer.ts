/**
 * Buffer / download wait logic for progressive and complete download modes.
 */

import { existsSync } from "fs";
import { isInitialBufferReady, shouldRetryWithoutFormatId, shouldRetryWithCdnUrl } from "./ffmpeg-utils";
import { retryYtDlpWithoutFormatId, retryYtDlpWithCdnUrl, type YtDlpDownloadState } from "./ffmpeg-download";
import type { FfmpegLoggers } from "./ffmpeg-types";
import { raceWithAbort, throwIfCancelled } from "./stream-cancelled";

const BUFFER_POLL_INTERVAL_MS = 100;
const BUFFER_POLL_MAX_ATTEMPTS = 300;
const SYNC_START_TIMEOUT_MS = 15_000;

/** Wait until the temp file holds enough data (or the download finished). */
const pollForBuffer = async (options: {
  state: YtDlpDownloadState;
  tempFilePath: string;
  minInitialBytes: number;
  tag: string;
  loggers: FfmpegLoggers;
  onReady?: () => void;
  signal?: AbortSignal;
}): Promise<boolean> => {
  const { state, tempFilePath, minInitialBytes, tag, loggers, onReady, signal } = options;

  for (let i = 0; i < BUFFER_POLL_MAX_ATTEMPTS; i++) {
    throwIfCancelled(signal);
    const fileSize = existsSync(tempFilePath) ? Bun.file(tempFilePath).size : 0;
    if (isInitialBufferReady(fileSize, minInitialBytes, state.exitCode)) {
      loggers.log(`[${tag}]`, `Temp file ready (${Math.round(fileSize / 1024)} KB), starting ffmpeg...`);
      onReady?.();
      return true;
    }
    if (state.exitCode !== null && state.exitCode !== 0 && state.exitCode !== 143) {
      loggers.log(`[${tag}]`, `[yt-dlp] Exited with code ${state.exitCode} — aborting buffer wait early`);
      return false;
    }
    await new Promise<void>((r) => setTimeout(r, BUFFER_POLL_INTERVAL_MS));
  }
  return false;
};

/** Wait for the shared "both tracks ready" start signal (bounded). */
const awaitSyncStart = async (options: {
  tag: string;
  loggers: FfmpegLoggers;
  waitForSyncStartSignal?: Promise<void>;
  signal?: AbortSignal;
}): Promise<void> => {
  const { tag, loggers, waitForSyncStartSignal, signal } = options;
  if (!waitForSyncStartSignal) return;
  throwIfCancelled(signal);
  loggers.log(`[${tag}]`, "Waiting for synchronized track start signal...");
  const startSyncResult = await raceWithAbort(Promise.race([
    waitForSyncStartSignal.then(() => "ready" as const),
    new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), SYNC_START_TIMEOUT_MS)),
  ]), signal);
  if (startSyncResult === "timeout") {
    loggers.error(`[${tag}]`, "Synchronized start wait timed out; starting track anyway.");
  }
};

export async function waitForCompleteDownload(options: {
  state: YtDlpDownloadState;
  tempFilePath: string;
  preferredFormatId: string | undefined;
  tag: string;
  loggers: FfmpegLoggers;
  notifyReadyForSyncStart?: () => void;
  waitForSyncStartSignal?: Promise<void>;
  cleanup: () => void;
  ytDlpPath: string;
  binDir: string;
  sourceUrl: string;
  youtubeUrl?: string;
  streamType: "video" | "audio";
  debugEnabled: boolean;
  videoId: string;
  signal?: AbortSignal;
}): Promise<void> {
  const {
    state, tempFilePath, preferredFormatId, tag, loggers,
    notifyReadyForSyncStart, waitForSyncStartSignal, cleanup,
    ytDlpPath, binDir, sourceUrl, youtubeUrl, streamType, debugEnabled, videoId, signal,
  } = options;

  loggers.log(`[${tag}]`, "Waiting for full download before starting ffmpeg...");
  let code = await raceWithAbort(state.exit as Promise<number>, signal);
  if (code !== 0 && code !== 143) {
    const shouldRetry = shouldRetryWithoutFormatId(code, state.stderrText, preferredFormatId);
    if (shouldRetry) {
      await retryYtDlpWithoutFormatId(state, { tempFilePath, ytDlpPath, binDir, sourceUrl, youtubeUrl, streamType, debugEnabled, videoId, loggers, tag });
      code = await raceWithAbort(state.exit as Promise<number>, signal);
    }
  }
  if (code !== 0 && code !== 143) {
    const shouldRetryCdn = shouldRetryWithCdnUrl(code, state.stderrText, sourceUrl, youtubeUrl);
    if (shouldRetryCdn) {
      await retryYtDlpWithCdnUrl(state, { tempFilePath, ytDlpPath, binDir, sourceUrl, streamType, debugEnabled, videoId, loggers, tag });
      code = await raceWithAbort(state.exit as Promise<number>, signal);
    }
  }
  if (code !== 0 && code !== 143) {
    cleanup();
    throw new Error(`${tag}: yt-dlp failed — exit ${code}`);
  }
  loggers.log(`[${tag}]`, "Download complete, starting ffmpeg...");
  if (notifyReadyForSyncStart) {
    notifyReadyForSyncStart();
  }
  await awaitSyncStart({ tag, loggers, waitForSyncStartSignal, signal });
}

export async function waitForProgressiveBuffer(options: {
  state: YtDlpDownloadState;
  tempFilePath: string;
  streamType: "video" | "audio";
  tag: string;
  loggers: FfmpegLoggers;
  notifyReadyForSyncStart?: () => void;
  waitForSyncStartSignal?: Promise<void>;
  cleanup: () => void;
  onPhaseChange?: (phase: "DOWNLOADING" | "BUFFERING" | "STREAMING") => void;
  ytDlpPath: string;
  binDir: string;
  sourceUrl: string;
  youtubeUrl?: string;
  preferredFormatId: string | undefined;
  debugEnabled: boolean;
  videoId: string;
  signal?: AbortSignal;
}): Promise<void> {
  const {
    state, tempFilePath, streamType, tag, loggers,
    notifyReadyForSyncStart, waitForSyncStartSignal, cleanup, onPhaseChange,
    ytDlpPath, binDir, sourceUrl, youtubeUrl, preferredFormatId, debugEnabled, videoId, signal,
  } = options;

  const minInitialBytes = streamType === "video" ? 10_000_000 : 100_000;
  loggers.log(`[${tag}]`, "Waiting for initial buffer...");

  const retryOptions = { tempFilePath, ytDlpPath, binDir, sourceUrl, youtubeUrl, streamType, debugEnabled, videoId, loggers, tag };
  const bufferOptions = {
    state, tempFilePath, minInitialBytes, tag, loggers, signal,
    onReady: () => onPhaseChange?.("BUFFERING"),
  };

  let fileReady = await pollForBuffer(bufferOptions);

  if (!fileReady && shouldRetryWithoutFormatId(state.exitCode, state.stderrText, preferredFormatId)) {
    await retryYtDlpWithoutFormatId(state, retryOptions);
    loggers.log(`[${tag}]`, "Retry download started, waiting again for initial buffer...");
    fileReady = await pollForBuffer(bufferOptions);
  }

  if (!fileReady && shouldRetryWithCdnUrl(state.exitCode, state.stderrText, sourceUrl, youtubeUrl)) {
    await retryYtDlpWithCdnUrl(state, retryOptions);
    loggers.log(`[${tag}]`, "[CDN fallback] Retry started, waiting for initial buffer...");
    fileReady = await pollForBuffer(bufferOptions);
  }

  if (!fileReady) {
    loggers.error(`[${tag}]`, `Temp file not ready after 30s! yt-dlp may have failed.`);
    try { (state.proc as ReturnType<typeof Bun.spawn> | null)?.kill("SIGTERM"); } catch { /* */ }
    cleanup();
    throw new Error(`${tag}: yt-dlp download failed — no data received after 30s`);
  }

  // Progressive mode starts as soon as the buffer is there: yt-dlp keeps
  // writing while ffmpeg reads the growing file at 1x. Waiting for the whole
  // download here (the old behaviour, capped at 120s) turned "progressive"
  // into a full download for every long video.
  if (state.proc !== null && state.exitCode === null) {
    loggers.log(`[${tag}]`, "[yt-dlp] Download continues in the background while ffmpeg reads the growing file.");
  } else {
    loggers.log(`[${tag}]`, "[yt-dlp] Download already complete when ffmpeg starts.");
  }

  if (notifyReadyForSyncStart) {
    notifyReadyForSyncStart();
  }
  await awaitSyncStart({ tag, loggers, waitForSyncStartSignal, signal });
}
