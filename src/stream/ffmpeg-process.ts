/**
 * ffmpeg process orchestration — spawnFfmpeg and binary test.
 */

import path from "path";
import { errorMessage } from "../utils/error";
import { existsSync, mkdirSync } from "fs";
import {
  getFfmpegPath,
  shouldWaitForDownloadComplete,
  shouldUseLockedFormatId,
  extractYouTubeId,
  inferTempExtension,
  buildTempFilePath,
} from "./ffmpeg-utils";
import { buildVideoStreamArgs, buildVideoCopyArgs, buildAudioStreamArgs } from "./ffmpeg-config";
import { createYtDlpState, cleanupTempFile, spawnYtDlpDownload } from "./ffmpeg-download";
import { waitForCompleteDownload, waitForProgressiveBuffer } from "./ffmpeg-buffer";
import { launchFfmpegStream } from "./ffmpeg-ffmpeg";
import { downloadCacheKey, lookupCompletedDownload } from "./download-cache";
import { probeHasAudioStream } from "./h264-probe";
import { raceWithAbort, throwIfCancelled } from "./stream-cancelled";
import type { SpawnFfmpegOptions, SpawnedProcess, FfmpegLoggers } from "./ffmpeg-types";

/**
 * Spawn ffmpeg process that reads from a temp file (downloaded by yt-dlp in parallel).
 *
 * REQ-002: Stable temp-file streaming approach.
 */
export const spawnFfmpeg = async (options: SpawnFfmpegOptions): Promise<SpawnedProcess> => {
  const {
    streamType, sourceUrl, youtubeUrl, formatId, rtpHost, rtpPort, payloadType, ssrc, bitrate,
    volume = 1, syncDelayMs = 0, debugEnabled = false, waitForDownloadComplete,
    expectedDurationSeconds, waitForSyncStartSignal, notifyReadyForSyncStart,
    onProgressTimeSeconds, startOffsetSeconds, videoPipelineMode = "transcode",
    hlsOutputDir, hlsAudioSource, lowLatency = false,
    sharedInputFrom, sharedDownloadDone, onTempFile, onDownloadDone,
    loggers, onPhaseChange, onEnd, signal,
  } = options;

  throwIfCancelled(signal);

  const ffmpegPath = getFfmpegPath();
  const binDir = path.dirname(ffmpegPath);
  const ytDlpPath = path.join(binDir, "yt-dlp");
  const tag = streamType.toUpperCase();

  const waitForFullDownload = waitForDownloadComplete ?? shouldWaitForDownloadComplete(streamType);
  const progressiveMode = !waitForFullDownload;
  // Copy mode must download the exact format that was probed for its
  // profile-level-id; an adaptive selector may pick another profile and make
  // the producer declaration wrong.
  const useLockedFormatId = shouldUseLockedFormatId(waitForFullDownload)
    || (streamType === "video" && videoPipelineMode === "copy");
  const preferredFormatId = useLockedFormatId ? formatId : undefined;
  const useDirectVideoInput = false;

  const videoId = extractYouTubeId(youtubeUrl || "");
  const tempExtension = inferTempExtension(streamType, preferredFormatId, progressiveMode);
  const ownTempFilePath = useDirectVideoInput
    ? undefined
    : buildTempFilePath(videoId, streamType, tempExtension);

  // Shared input (audio reuses the video download): no own download, no own
  // temp file - the input is whatever path the shared promise resolves to.
  // Only valid when that file really carries an audio stream: a direct m3u8
  // master resolves audioUrl === streamUrl, but yt-dlp's `bv` download can be
  // a video-only rendition while `ba` picks an audio rendition (measured:
  // Apple fmp4 master -> video-only file, audio ffmpeg exited 234). So the
  // shared file is probed, and without an audio stream the audio track falls
  // back to its own download.
  let sharedInput = sharedInputFrom
    ? ((await raceWithAbort(sharedInputFrom, signal)) ?? null)
    : null;
  if (sharedInput && sharedDownloadDone) {
    const sharedCode = await raceWithAbort(sharedDownloadDone, signal);
    if (sharedCode !== null && sharedCode !== 0 && sharedCode !== 143) {
      throw new Error(`${tag}: shared download failed — exit ${sharedCode}`);
    }
    if (!existsSync(sharedInput)) {
      // A completed download is moved into the completed-cache on exit 0.
      const cached = lookupCompletedDownload(downloadCacheKey("video", videoId, preferredFormatId))
        ?? lookupCompletedDownload(downloadCacheKey("video", videoId, undefined));
      if (cached) sharedInput = cached;
    }
    if (streamType === "audio") {
      const hasAudio = await probeHasAudioStream(sharedInput, loggers);
      if (hasAudio !== true) {
        loggers.log(`[${tag}]`, `Shared input ${path.basename(sharedInput)} has no audio stream — downloading audio separately`);
        sharedInput = null;
      }
    }
  }
  const tempFilePath = useDirectVideoInput || sharedInput
    ? undefined
    : ownTempFilePath;
  if (tempFilePath) onTempFile?.(tempFilePath);

  const cleanup = (): void => cleanupTempFile(tempFilePath, debugEnabled, tag, loggers);

  const ytDlpState = createYtDlpState();

  // A seek (or a live volume change) restarts the pipeline; a completed
  // download from the same item is reused instead of downloading from 0 again.
  const cacheKey = downloadCacheKey(streamType, videoId, preferredFormatId);
  const cachedInput = sharedInput || useDirectVideoInput ? null : lookupCompletedDownload(cacheKey);
  const reusedFromCache = cachedInput !== null;

  if (sharedInput) {
    loggers.log(`[${tag}]`, `Reusing shared input: ${path.basename(sharedInput)}`);
  } else if (reusedFromCache) {
    loggers.log(`[${tag}]`, `Reusing completed download: ${path.basename(cachedInput!)}`);
  } else if (!useDirectVideoInput && tempFilePath) {
    const cacheDir = path.dirname(tempFilePath);
    mkdirSync(cacheDir, { recursive: true });

    loggers.log(`[${tag}]`, `Phase: DOWNLOADING — yt-dlp downloading to: ${path.basename(tempFilePath)}`);

    spawnYtDlpDownload(ytDlpState, {
      ytDlpPath, binDir, sourceUrl, youtubeUrl,
      formatId: preferredFormatId, streamType, debugEnabled,
      tempFilePath, videoId, loggers, tag, signal,
    });

    loggers.log(`[Phase] DOWNLOADING — yt-dlp pipe started on temp file: ${path.basename(tempFilePath)}`);
    onPhaseChange?.("DOWNLOADING");
    // Only now is `exit` a real promise (createYtDlpState starts with null).
    onDownloadDone?.(ytDlpState.exit as Promise<number | null>);
  }
  if (reusedFromCache || sharedInput || useDirectVideoInput || !tempFilePath) {
    onDownloadDone?.(Promise.resolve(0));
  }

  loggers.log(`[${tag}]`, `[RTP Config] PT=${payloadType}, SSRC=${ssrc}, dest=rtp://${rtpHost}:${rtpPort}`);

  try {
    if (sharedInput) {
      loggers.log(`[${tag}]`, `Shared input ready: ${path.basename(sharedInput)}`);
      notifyReadyForSyncStart?.();
    } else if (reusedFromCache) {
      notifyReadyForSyncStart?.();
    } else if (!useDirectVideoInput && waitForFullDownload && tempFilePath) {
      await waitForCompleteDownload({
        state: ytDlpState, tempFilePath, preferredFormatId,
        tag, loggers, notifyReadyForSyncStart, waitForSyncStartSignal,
        cleanup, ytDlpPath, binDir, sourceUrl, youtubeUrl, streamType, debugEnabled, videoId, signal,
      });
    } else if (!useDirectVideoInput && tempFilePath) {
      await waitForProgressiveBuffer({
        state: ytDlpState, tempFilePath, streamType,
        tag, loggers, notifyReadyForSyncStart, waitForSyncStartSignal,
        cleanup, onPhaseChange, ytDlpPath, binDir, sourceUrl, youtubeUrl, preferredFormatId, debugEnabled, videoId, signal,
      });
    }
  } catch (err) {
    // Cancelled while waiting: stop yt-dlp and drop the partial file.
    try { ytDlpState.proc?.kill("SIGTERM"); } catch { /* */ }
    cleanup();
    throw err;
  }

  // Symmetrisches Start-Gate: BEIDE Spuren warten auf dasselbe Signal.
  //
  // Vorher startete Video, sobald 10 MB gepuffert waren, Audio aber erst nach
  // dem vollständigen Download - gemessener Versatz 7-17 s (Mittel 12 s). Das
  // Signal wird aufgelöst, sobald beide Spuren "ready" gemeldet haben; der
  // Timeout verhindert, dass eine fehlende Audiospur den Stream blockiert.
  if (waitForSyncStartSignal) {
    await raceWithAbort(Promise.race([
      waitForSyncStartSignal,
      new Promise<void>((resolve) => setTimeout(resolve, 60000)),
    ]), signal);
    loggers.log(`[${tag}]`, "Synchronized start signal received — spawning ffmpeg");
  }
  throwIfCancelled(signal);

  const useRealtimeReading = true;
  // The download may have completed (exit 0) and been moved into the
  // completed-cache while this track was still waiting for its start signal.
  // The temp path from the start is then gone; read the cached copy instead.
  const completedPath = !sharedInput && !cachedInput && tempFilePath && !existsSync(tempFilePath)
    ? lookupCompletedDownload(cacheKey)
    : null;
  const ffmpegInput = sharedInput
    ?? (useDirectVideoInput ? sourceUrl : (cachedInput ?? completedPath ?? tempFilePath));
  if (!ffmpegInput) {
    cleanup();
    throw new Error(`${tag}: missing ffmpeg input`);
  }

  const fullDownloadModePassed = waitForFullDownload;
  const videoArgsOptions = {
    inputPath: ffmpegInput, rtpHost, rtpPort, payloadType, ssrc, bitrate,
    realtimeReading: useRealtimeReading, fullDownloadMode: fullDownloadModePassed, debugEnabled,
    startOffsetSeconds,
    // Only a video tee needs a directory; the audio process ignores it.
    ...(streamType === "video" && hlsOutputDir ? { hlsOutputDir, hlsAudioSource, lowLatency } : {}),
  };
  const args = streamType === "video"
    ? (videoPipelineMode === "copy"
        ? buildVideoCopyArgs(videoArgsOptions)
        : buildVideoStreamArgs(videoArgsOptions))
    : buildAudioStreamArgs({
        inputPath: ffmpegInput, rtpHost, rtpPort, payloadType, ssrc, bitrate,
        volume, syncDelayMs, realtimeReading: useRealtimeReading, fullDownloadMode: fullDownloadModePassed, debugEnabled,
        startOffsetSeconds,
      });

  const spawned = launchFfmpegStream({
    ffmpegPath, args, tag, loggers, debugEnabled, fullDownloadModePassed,
    onProgressTimeSeconds, expectedDurationSeconds, onPhaseChange, onEnd,
    cleanup, ytDlpProc: ytDlpState.proc,
  });

  // The temp file is what cleanup/teardown has to remove. A cached input is
  // deliberately left in place (that is what makes the next seek cheap).
  return {
    ...spawned,
    tempFilePath: reusedFromCache || sharedInput ? undefined : tempFilePath,
  };
};

/**
 * Test if ffmpeg binary is available and functional.
 * Returns version info if successful, throws an error otherwise.
 */
export const testFfmpegBinary = async (loggers?: FfmpegLoggers): Promise<string> => {
  const ffmpegPath = getFfmpegPath();

  try {
    const proc = Bun.spawn({
      cmd: [ffmpegPath, "-version"],
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });

    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      throw new Error(`ffmpeg returned exit code ${exitCode}`);
    }

    const reader = proc.stdout!.getReader();
    const decoder = new TextDecoder();
    let output = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      output += decoder.decode(value);
    }

    const firstLine = output.split("\n")[0] || "ffmpeg (unknown version)";
    loggers?.debug?.("[FFmpeg Binary Test]", "✓ Binary available:", firstLine);
    return firstLine;
  } catch (err) {
    const msg = errorMessage(err);
    loggers?.error?.("[FFmpeg Binary Test]", "✗ Binary test failed:", msg);
    throw new Error(`ffmpeg binary not available or not functional: ${msg}`);
  }
};
