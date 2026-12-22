/**
 * Stream orchestration — start a full video+audio stream for a channel.
 *
 * Pipeline: yt-dlp → ffmpeg → Mediasoup → Sharkord
 */
import type { QueueItem } from "../queue/types";
import { normalizeVolume, spawnFfmpeg } from "../stream/ffmpeg";
import type { FfmpegLoggers, SpawnedProcess } from "../stream/ffmpeg";
import { StreamManager } from "../stream/stream-manager";
import { SyncController } from "../sync/sync-controller";
import { STREAM_KEY } from "../utils/constants";
import type { PluginContext } from "../utils/settings";
import { resolveEffectiveSettings } from "../utils/settings";
import { debugLogFormattedSettings } from "../utils/debug";
import { resolveVoiceActions } from "../utils/voice-compat";
import {
  adaptiveAudioDelayMsByChannel,
  getAdaptiveAudioDelayMs,
  lastStreamModeMsByChannel,
  MAX_AUDIO_DELAY_MS,
  MIN_AUDIO_DELAY_MS,
  SYNC_RESYNC_COOLDOWN_MS,
  SYNC_RESYNC_THRESHOLD_MS,
} from "./streaming-state";

/** Audio progress before a lag reading counts as steady state (encoder warm-up). */
const SYNC_RESYNC_STEADY_SECONDS = 8;
/** Consecutive over-threshold ticks required before restarting the pipeline. */
const SYNC_RESYNC_CONFIRMATIONS = 2;
import {
  createStreamSyncContext,
  markTrackReady,
  handleTrackEnd,
  collectDriftSample,
  correctedDelayMs,
  estimateAudioLagMs,
} from "./streaming-sync";
import { createMediasoupProducers, resolveVideoCodecSource, routerHasH264Profile } from "./streaming-setup";
import { profileLevelIdForMode } from "../stream/h264-profile";
import { probeHasAudioStream } from "../stream/h264-probe";
import { monitorProducers, scheduleHealthCheck } from "./monitoring";
import { isStreamCancelled, StreamCancelledError } from "../stream/stream-cancelled";
import { markHlsEnded, openHlsDir } from "../stream/hls-serving";

/** In-flight stream starts per channel (aborted by stop / new start / voice close). */
const pendingStarts = new Map<number, AbortController>();

/**
 * Which pipeline is the current one per channel.
 *
 * A seek or a resync replaces the pipeline; the replaced ffmpeg processes can
 * still deliver a progress tick before they die. Those stale ticks were added
 * to the *new* position base (seek to 30 showed 43 = 30 + last old tick).
 * Every start and every cancel bumps the token, and progress callbacks only
 * act while their token is still current.
 */
const pipelineTokens = new Map<number, number>();

const bumpPipelineToken = (channelId: number): number => {
  const token = (pipelineTokens.get(channelId) ?? 0) + 1;
  pipelineTokens.set(channelId, token);
  return token;
};

/** Abort a start that is still resolving, downloading or waiting for sync. */
export const cancelPendingStart = (channelId: number): void => {
  // Stale progress of the old pipeline must not touch the position any more.
  bumpPipelineToken(channelId);
  const controller = pendingStarts.get(channelId);
  if (!controller) return;
  pendingStarts.delete(channelId);
  controller.abort();
};

/** Watchdog retries per channel, kept across the restarts they cause. */
const watchdogRetriesByChannel = new Map<number, { count: number; at: number }>();
const WATCHDOG_RETRY_RESET_MS = 120_000;
const MAX_WATCHDOG_RETRIES = 2;

const nextWatchdogRetry = (channelId: number): number => {
  const now = Date.now();
  const entry = watchdogRetriesByChannel.get(channelId);
  const count = entry && now - entry.at < WATCHDOG_RETRY_RESET_MS ? entry.count + 1 : 1;
  watchdogRetriesByChannel.set(channelId, { count, at: now });
  return count;
};

const clearWatchdogRetries = (channelId: number): void => {
  watchdogRetriesByChannel.delete(channelId);
};

export const startStream = async (
  ctx: PluginContext,
  channelId: number,
  item: QueueItem,
  streamManager: StreamManager,
  syncController: SyncController,
  startOffsetSeconds = 0
): Promise<void> => {
  try {
    const settings = resolveEffectiveSettings(ctx);
    const loggers: FfmpegLoggers = {
      log: (...m) => ctx.logger.log(`[stream:${channelId}]`, ...m),
      error: (...m) => ctx.logger.error(`[stream:${channelId}]`, ...m),
      // SDK 2: diagnostics always go to the debug channel; the host does the
      // filtering (no plugin-side debugMode gate anymore).
      debug: (...m) => ctx.logger.debug(`[stream:${channelId}]`, ...m),
    };

    ctx.logger.log(`[stream:${channelId}] Starting RTP stream: ${item.title}`);
    // A new start supersedes any start that is still in preparation.
    cancelPendingStart(channelId);
    const pipelineToken = bumpPipelineToken(channelId);
    const startController = new AbortController();
    pendingStarts.set(channelId, startController);
    const signal = startController.signal;
    streamManager.cleanup(channelId);

    const voiceActions = resolveVoiceActions(ctx);
    const router = voiceActions.getRouter(channelId);
    const { ip, announcedAddress } = await voiceActions.getListenInfo();

    if (!router) {
      throw new Error(`No Mediasoup router available for channel ${channelId}`);
    }

    // The producer's profile-level-id must describe the bitstream actually sent:
    // the source SPS in copy mode, the libx264 baseline target in transcode mode.
    // Producers are created before ffmpeg (and thus before the temp file), so the
    // source input itself is probed with ffprobe. Copy mode locks the download
    // to the probed format (ffmpeg-process.ts) so the bitstream matches.
    let videoPipelineMode: "copy" | "transcode" = settings.videoPipelineMode;
    let videoCodec = await resolveVideoCodecSource(item.streamUrl, videoPipelineMode, {
      log: (m) => ctx.logger.log(m),
      debug: (m) => ctx.logger.debug(m),
      error: (m) => ctx.logger.error(m),
    });
    if (videoPipelineMode === "copy" && videoCodec.probed === false) {
      // A guessed profile-level-id makes browsers drop the video track without
      // an error. Re-encoding with a known declaration is the safe fallback.
      ctx.logger.error(
        `[stream:${channelId}] Copy mode: source profile could not be probed — falling back to transcode`
      );
      videoPipelineMode = "transcode";
      videoCodec = { mode: "transcode", probed: true };
    }
    if (videoPipelineMode === "copy") {
      // The producer has to name a profile the router actually offers; a
      // fallback to the router's first H264 entry while the SPS says otherwise
      // is the documented black-video case. Transcode declares 42e01f, which
      // matches the host's router.
      const copyDeclared = profileLevelIdForMode("copy", videoCodec);
      if (!routerHasH264Profile(router, copyDeclared)) {
        ctx.logger.error(
          `[stream:${channelId}] Copy mode: router offers no H264 codec for profile-level-id ${copyDeclared} — falling back to transcode`
        );
        videoPipelineMode = "transcode";
        videoCodec = { mode: "transcode", probed: true };
      }
    }

    if (signal.aborted) throw new StreamCancelledError();

    const { audioTransport, videoTransport, audioProducer, videoProducer, rtpTargetHost } =
      await createMediasoupProducers(ctx, channelId, router, ip, announcedAddress, videoCodec);

    if (signal.aborted) throw new StreamCancelledError();

    const volume = syncController.getVolume(channelId);
    const normalizedVolume = normalizeVolume(volume);
    const fullDownloadMode = settings.fullDownloadMode;
    const videoBitrate = `${settings.videoBitrateKbps}k`;
    const audioBitrate = `${settings.audioBitrateKbps}k`;

    const lastMode = lastStreamModeMsByChannel.get(channelId);
    if (lastMode !== undefined && lastMode !== fullDownloadMode) {
      ctx.logger.log(`[stream:${channelId}] [SYNC] Mode changed — resetting adaptive audio delay`);
      adaptiveAudioDelayMsByChannel.delete(channelId);
    }
    lastStreamModeMsByChannel.set(channelId, fullDownloadMode);
    const audioSyncDelayMs = getAdaptiveAudioDelayMs(channelId, fullDownloadMode, videoPipelineMode);

    ctx.logger.log(`[stream:${channelId}] Settings: volume=${volume}%, videoBitrate=${videoBitrate}, audioBitrate=${audioBitrate}, fullDownloadMode=${fullDownloadMode}, videoPipelineMode=${videoPipelineMode}`);
    ctx.logger.log(`[stream:${channelId}] [SYNC] Audio delay compensation: ${audioSyncDelayMs}ms`);
    debugLogFormattedSettings(ctx, settings);

    const sync = createStreamSyncContext(channelId, fullDownloadMode, audioSyncDelayMs);
    const syncStartSignal = new Promise<void>((resolve) => { sync.resolveSyncStart = resolve; });

    // The plugin's own viewer plays this HLS copy; the RTP output below is what
    // the voice channel hears. dataPath survives updates, the playlist does not.
    const hls = openHlsDir(ctx.dataPath, channelId);

    // Probe the audio URL once for an audio stream; both the viewer HLS tee
    // and the "share the video download" decision use the answer:
    // - HLS tee: a video-only variant as audio source made ffmpeg exit 234.
    // - shareVideoInput: without audio in the source the audio track starts
    //   its own download right away instead of waiting for the whole video
    //   download first (measured ~40 s waiting only to find out).
    const audioSourceHasAudio = await probeHasAudioStream(item.audioUrl, loggers);
    let hlsAudioSource: string | undefined;
    if (hls.dir) {
      if (audioSourceHasAudio === true) {
        hlsAudioSource = item.audioUrl;
      } else {
        ctx.logger.log(
          `[stream:${channelId}] HLS tee: audio source has no audio stream (${audioSourceHasAudio === false ? "probed" : "probe failed"}) — viewer HLS is video-only`
        );
      }
    }

    const phaseCallbackRef: { fn: ((phase: "DOWNLOADING" | "BUFFERING" | "STREAMING") => void) | null } = { fn: null };

    // Direct-HLS items resolve audioUrl === streamUrl: a separate audio
    // download would fetch the whole video a second time (measured 571 MB,
    // ~40 s start). The audio track reuses the video temp file instead and
    // waits for the video download to complete. The video track hands over
    // its temp path and download-completion promise as soon as it knows them;
    // a failed video resolves both so the audio cannot hang.
    const shareVideoInput = item.audioUrl === item.streamUrl && audioSourceHasAudio === true;
    let resolveVideoTemp!: (path: string | undefined) => void;
    const videoTempPromise = new Promise<string | undefined>((resolve) => { resolveVideoTemp = resolve; });
    let resolveVideoDownload!: (code: number | null) => void;
    const videoDownloadDone = new Promise<number | null>((resolve) => { resolveVideoDownload = resolve; });

    const videoPromise = spawnFfmpeg({
      streamType: "video",
      sourceUrl: item.streamUrl,
      youtubeUrl: item.youtubeUrl,
      formatId: item.videoFormatId,
      rtpHost: rtpTargetHost,
      rtpPort: (videoTransport as any).tuple?.localPort,
      payloadType: (videoProducer as any).rtpParameters?.codecs?.[0]?.payloadType ?? 96,
      ssrc: (videoProducer as any).rtpParameters?.encodings?.[0]?.ssrc || 1,
      bitrate: videoBitrate,
      videoPipelineMode,
      hlsOutputDir: hls.dir,
      // The player needs its own audio: this process runs with `-an`.
      hlsAudioSource,
      // Transcode only; copy mode is bounded by the source GOP (documented in README).
      lowLatency: settings.lowLatency,
      // Debug cache copies are opt-in; with false the downloaded temp files are
      // deleted again (REQ-037) instead of accumulating on disk.
      debugEnabled: false,
      waitForDownloadComplete: fullDownloadMode,
      expectedDurationSeconds: item.duration,
      signal,
      notifyReadyForSyncStart: () => markTrackReady(ctx, sync, "VIDEO"),
      waitForSyncStartSignal: syncStartSignal,
      startOffsetSeconds,
      onTempFile: (p) => resolveVideoTemp(p),
      onDownloadDone: (done) => { void done.then((code) => resolveVideoDownload(code ?? null), () => resolveVideoDownload(null)); },
      onPhaseChange: (phase) => phaseCallbackRef.fn?.(phase),
      onProgressTimeSeconds: (seconds) => {
        if (pipelineTokens.get(channelId) !== pipelineToken) return;
        sync.videoProgressSeconds = seconds;
        sync.videoProgressUpdatedAtMs = Date.now();
        syncController.reportProgress(channelId, seconds);
        collectDriftSample(ctx, sync);
      },
      loggers,
      onEnd: async (exitCode) => {
        ctx.logger.log(`[stream:${channelId}] Video ffmpeg ended (code ${exitCode ?? "null"})`);
        // The playlist is kept for a final read, but no more segments arrive.
        markHlsEnded(channelId);
        await handleTrackEnd(ctx, sync, "video", streamManager, syncController, exitCode);
      },
    });

    const releaseSyncGate = (): void => {
      if (!sync.syncStartReleased) { sync.syncStartReleased = true; sync.resolveSyncStart?.(); }
    };
    void videoPromise.then(
      (proc) => { streamManager.setPendingProcess(channelId, "video", proc); },
      () => { resolveVideoTemp(undefined); resolveVideoDownload(null); releaseSyncGate(); }
    );

    const audioPromise = spawnFfmpeg({
      streamType: "audio",
      sourceUrl: item.audioUrl,
      youtubeUrl: item.youtubeUrl,
      formatId: item.audioFormatId,
      ...(shareVideoInput ? { sharedInputFrom: videoTempPromise, sharedDownloadDone: videoDownloadDone } : {}),
      rtpHost: rtpTargetHost,
      rtpPort: (audioTransport as any).tuple?.localPort,
      payloadType: (audioProducer as any).rtpParameters?.codecs?.[0]?.payloadType ?? 111,
      ssrc: (audioProducer as any).rtpParameters?.encodings?.[0]?.ssrc || 1,
      bitrate: audioBitrate,
      volume: normalizedVolume,
      syncDelayMs: audioSyncDelayMs,
      debugEnabled: false,
      waitForDownloadComplete: fullDownloadMode,
      expectedDurationSeconds: item.duration,
      signal,
      notifyReadyForSyncStart: () => markTrackReady(ctx, sync, "AUDIO"),
      waitForSyncStartSignal: syncStartSignal,
      startOffsetSeconds,
      onProgressTimeSeconds: (seconds) => {
        if (pipelineTokens.get(channelId) !== pipelineToken) return;
        sync.audioProgressSeconds = seconds;
        sync.audioProgressUpdatedAtMs = Date.now();
        collectDriftSample(ctx, sync);
      },
      loggers,
      onEnd: async (exitCode) => {
        ctx.logger.log(`[stream:${channelId}] Audio ffmpeg ended (code ${exitCode ?? "null"})`);
        await handleTrackEnd(ctx, sync, "audio", streamManager, syncController, exitCode);
      },
    });

    void audioPromise.then(
      (proc) => { streamManager.setPendingProcess(channelId, "audio", proc); },
      () => { releaseSyncGate(); }
    );

    const results = await Promise.allSettled([videoPromise, audioPromise]);
    const failed = results.find((r) => r.status === "rejected");
    if (failed) {
      if (!sync.syncStartReleased) { sync.syncStartReleased = true; sync.resolveSyncStart?.(); }
      for (const r of results) {
        if (r.status === "fulfilled") { try { r.value.kill(); } catch { /* */ } }
      }
      throw failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason));
    }

    if (signal.aborted) {
      // Cancelled right as both pipelines came up: do not register the stream.
      for (const r of results) {
        if (r.status === "fulfilled") { try { r.value.kill(); } catch { /* */ } }
      }
      throw new StreamCancelledError();
    }

    const ffmpegVideoProc = (results[0] as PromiseFulfilledResult<SpawnedProcess>).value;
    const ffmpegAudioProc = (results[1] as PromiseFulfilledResult<SpawnedProcess>).value;
    sync.ffmpegVideoProcRef = ffmpegVideoProc;
    sync.ffmpegAudioProcRef = ffmpegAudioProc;

    ctx.logger.log(`[stream:${channelId}] ffmpeg spawned (video PID: ${ffmpegVideoProc.process.pid}, audio PID: ${ffmpegAudioProc.process.pid})`);

    const preparationTitle = `⏳ Wird vorbereitet… — ${item.title}`;
    const streamHandle = voiceActions.createStream({
      channelId,
      key: STREAM_KEY,
      title: preparationTitle,
      producers: { audio: audioProducer, video: videoProducer },
    });

    phaseCallbackRef.fn = (phase) => {
      const title = phase === "BUFFERING" ? `⏸ Wird gepuffert… — ${item.title}` : item.title;
      try { streamHandle.update({ title }); } catch { /* */ }
      // A pause issued while the video was still loading could not touch the
      // producers; apply it now that they exist, so state and reality agree.
      if (phase === "STREAMING" && syncController.isPaused(channelId)) {
        streamManager.pauseChannelStream(channelId);
        ctx.logger.log(`[stream:${channelId}] Started paused (the pause was requested while loading)`);
      }
    };

    if (pendingStarts.get(channelId) === startController) pendingStarts.delete(channelId);

    streamManager.setActive(channelId, {
      audioTransport: audioTransport as any,
      videoTransport: videoTransport as any,
      audioProducer: audioProducer as any,
      videoProducer: videoProducer as any,
      videoProcess: ffmpegVideoProc,
      audioProcess: ffmpegAudioProc,
      streamHandle,
      router: router as any,
      videoTempFile: ffmpegVideoProc.tempFilePath,
      audioTempFile: ffmpegAudioProc.tempFilePath,
    });
    streamManager.clearPendingProcesses(channelId);
    // A pause requested while the pipeline was still preparing froze the
    // processes; make sure the registered stream carries the same state.
    if (syncController.isPaused(channelId)) {
      streamManager.pauseChannelStream(channelId);
      ctx.logger.log(`[stream:${channelId}] Started paused (the pause was requested while loading)`);
    }

    {
      let lastResyncAt = 0;
      let resyncing = false;
      let lagOverCount = 0;
      const avTimer = setInterval(() => {
        if (!streamManager.isActive(channelId)) { clearInterval(avTimer); return; }

        // Reconnect: a closed producer means the RTP path is gone (transport
        // dropped / producer torn down by the host). Restart at the position.
        const resources = streamManager.getResources(channelId);
        if (resources && (resources.videoProducer?.closed || resources.audioProducer?.closed)) {
          if (!resyncing && Date.now() - lastResyncAt >= SYNC_RESYNC_COOLDOWN_MS) {
            resyncing = true;
            lastResyncAt = Date.now();
            // Samples of the dead pipeline must not overwrite the delay later.
            sync.driftAdapted = true;
            const reconnectAt = Math.max(0, syncController.getPosition(channelId));
            ctx.logger.error(
              `[stream:${channelId}] Producer closed — reconnecting at ${Math.round(reconnectAt)}s`
            );
            void syncController.restartAt(channelId, reconnectAt).then((restarted) => {
              if (!restarted) {
                ctx.logger.error(`[stream:${channelId}] Reconnect skipped: no current item to restart`);
              }
            }).catch((err: unknown) => {
              ctx.logger.error(`[stream:${channelId}] Reconnect failed:`, err);
            });
          }
          return;
        }

        const lagMs = estimateAudioLagMs(sync);
        if (lagMs === null) return;
        if (Math.abs(lagMs) > 40) {
          ctx.logger.error(`[stream:${channelId}] [av-sync] WARNING: audio lag ${lagMs}ms`);
        } else {
          ctx.logger.debug(`[stream:${channelId}] [av-sync] lag=${lagMs}ms`);
        }

        // Live correction: the delay is baked into the audio filter at start,
        // so a large lag can only be fixed by restarting the pipeline at the
        // current position with a corrected delay.
        //
        // Startup is not steady state: right after the spawn the audio track
        // is often ahead by more than a second while the video encoder warms
        // up, and a single reading there restarted the pipeline seconds after
        // it had started. Only after the audio has played a few seconds and
        // two consecutive ticks agree is the lag acted on.
        const position = syncController.getPosition(channelId);
        const steady = (sync.audioProgressSeconds ?? 0) >= SYNC_RESYNC_STEADY_SECONDS;
        if (steady && Math.abs(lagMs) >= SYNC_RESYNC_THRESHOLD_MS) {
          lagOverCount += 1;
        } else {
          lagOverCount = 0;
        }
        if (
          !resyncing &&
          !syncController.isPaused(channelId) &&
          position > 1 &&
          lagOverCount >= SYNC_RESYNC_CONFIRMATIONS &&
          Date.now() - lastResyncAt >= SYNC_RESYNC_COOLDOWN_MS
        ) {
          resyncing = true;
          lastResyncAt = Date.now();
          lagOverCount = 0;
          // The old pipeline's drift samples must not overwrite the delay set here.
          sync.driftAdapted = true;
          const target = Math.max(
            MIN_AUDIO_DELAY_MS,
            Math.min(MAX_AUDIO_DELAY_MS, Math.round(audioSyncDelayMs - lagMs))
          );
          adaptiveAudioDelayMsByChannel.set(channelId, target);
          ctx.logger.error(
            `[stream:${channelId}] [av-sync] Lag ${lagMs}ms exceeds ${SYNC_RESYNC_THRESHOLD_MS}ms — resyncing at ${Math.round(position)}s with delay ${target}ms`
          );
          void syncController.restartAt(channelId, position).then((restarted) => {
            if (!restarted) {
              ctx.logger.error(`[stream:${channelId}] [av-sync] Resync skipped: no current item to restart`);
            }
          }).catch((err: unknown) => {
            ctx.logger.error(`[stream:${channelId}] [av-sync] Resync failed:`, err);
          });
        }
      }, 5000);
      // Stop the timer when the pipeline is torn down, not on the next tick.
      streamManager.addCleanupHook(channelId, () => clearInterval(avTimer));
    }

    streamManager.startWatchdog(channelId, {
      expectedDurationSeconds: Math.max(0, (item.duration ?? 0) - startOffsetSeconds),
      loggers,
      onPrematureExit: async (retryCount) => {
        const attempt = nextWatchdogRetry(channelId);
        if (attempt > MAX_WATCHDOG_RETRIES) {
          ctx.logger.error(`[stream:${channelId}] [watchdog] FATAL: stream died after ${MAX_WATCHDOG_RETRIES} retries`);
          clearWatchdogRetries(channelId);
          streamManager.cleanup(channelId);
          try { await syncController.skip(channelId); } catch (e) { /* */ }
          return;
        }
        const resumeAt = Math.max(0, syncController.getPosition(channelId));
        ctx.logger.error(`[stream:${channelId}] [watchdog] Premature exit — retry ${attempt}/${MAX_WATCHDOG_RETRIES} (was retryCount=${retryCount}) at ${Math.round(resumeAt)}s`);
        streamManager.cleanup(channelId);
        try {
          await syncController.restartAt(channelId, resumeAt);
        } catch (e) { /* */ }
      },
      onFatalExit: () => {
        ctx.logger.error(`[stream:${channelId}] [watchdog] FATAL: stream died after max retries`);
        clearWatchdogRetries(channelId);
        streamManager.cleanup(channelId);
        void syncController.skip(channelId).catch(() => { /* */ });
      },
    });

    let streamingDetected = false;
    monitorProducers(ctx, channelId, videoProducer, audioProducer, streamHandle, item.title, () => { streamingDetected = true; });
    scheduleHealthCheck(ctx, channelId, videoProducer, audioProducer, streamManager);

    setTimeout(() => {
      if (!streamManager.isActive(channelId) || streamingDetected) return;
      ctx.logger.error(`[stream:${channelId}] ⚠ Stream preparation timeout after 30s`);
      try { streamHandle.update({ title: `⚠ Vorbereitung dauert — ${item.title}` }); } catch { /* */ }
    }, 30_000);

  } catch (error) {
    if (isStreamCancelled(error)) {
      // Deliberate cancel (stop / new start / voice closed): nothing to report.
      ctx.logger.log(`[stream:${channelId}] Start cancelled during preparation`);
      pendingStarts.delete(channelId);
      streamManager.cleanup(channelId);
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    ctx.logger.error(`[startStream] FATAL ERROR for channel ${channelId}:`, msg);
    pendingStarts.delete(channelId);
    streamManager.cleanup(channelId);
    syncController.setPlaying(channelId, false);
    syncController.setHostUserId(channelId, null);
    throw new Error(`Stream startup failed: ${msg}`);
  }
};

export { clearWatchdogRetries, correctedDelayMs };
