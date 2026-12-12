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
  getAdaptiveAudioDelayMs,
  lastStreamModeMsByChannel,
  adaptiveAudioDelayMsByChannel,
} from "./streaming-state";
import { createStreamSyncContext, markTrackReady, handleTrackEnd, collectDriftSample } from "./streaming-sync";
import { createMediasoupProducers, resolveVideoCodecSource } from "./streaming-setup";
import { monitorProducers, scheduleHealthCheck } from "./monitoring";
import { queueManager } from "../utils/plugin-state";
import { markHlsEnded, openHlsDir } from "../stream/hls-serving";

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
    streamManager.cleanup(channelId);

    const voiceActions = resolveVoiceActions(ctx);
    const router = voiceActions.getRouter(channelId);
    const { ip, announcedAddress } = await voiceActions.getListenInfo();

    if (!router) {
      throw new Error(`No Mediasoup router available for channel ${channelId}`);
    }

    // The producer's profile-level-id must describe the bitstream actually sent:
    // the source SPS in copy mode, the libx264 baseline target in transcode mode.
    // Producers are created before ffmpeg (and thus before the temp file), so in
    // copy mode the source input itself is probed with ffprobe.
    const videoPipelineMode: "copy" | "transcode" = settings.videoPipelineMode;
    const videoCodec = await resolveVideoCodecSource(item.streamUrl, videoPipelineMode, {
      log: (m) => ctx.logger.log(m),
      debug: (m) => ctx.logger.debug(m),
      error: (m) => ctx.logger.error(m),
    });

    const { audioTransport, videoTransport, audioProducer, videoProducer, rtpTargetHost } =
      await createMediasoupProducers(ctx, channelId, router, ip, announcedAddress, videoCodec);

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
    const audioSyncDelayMs = getAdaptiveAudioDelayMs(channelId, fullDownloadMode);

    ctx.logger.log(`[stream:${channelId}] Settings: volume=${volume}%, videoBitrate=${videoBitrate}, audioBitrate=${audioBitrate}, fullDownloadMode=${fullDownloadMode}`);
    ctx.logger.log(`[stream:${channelId}] [SYNC] Audio delay compensation: ${audioSyncDelayMs}ms`);
    debugLogFormattedSettings(ctx, settings);

    const sync = createStreamSyncContext(channelId, fullDownloadMode, audioSyncDelayMs);
    const syncStartSignal = new Promise<void>((resolve) => { sync.resolveSyncStart = resolve; });

    // The plugin's own viewer plays this HLS copy; the RTP output below is what
    // the voice channel hears. dataPath survives updates, the playlist does not.
    const hls = openHlsDir(ctx.dataPath, channelId);

    const phaseCallbackRef: { fn: ((phase: "DOWNLOADING" | "BUFFERING" | "STREAMING") => void) | null } = { fn: null };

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
      hlsAudioSource: item.audioUrl,
      // Transcode only; copy mode is bounded by the source GOP (documented in README).
      lowLatency: settings.lowLatency,
      // No plugin-side debug switch anymore: debug output goes through
      // logger.debug, and the host decides what it keeps.
      debugEnabled: true,
      waitForDownloadComplete: fullDownloadMode,
      expectedDurationSeconds: item.duration,
      notifyReadyForSyncStart: () => markTrackReady(ctx, sync, "VIDEO"),
      waitForSyncStartSignal: syncStartSignal,
      startOffsetSeconds,
      onPhaseChange: (phase) => phaseCallbackRef.fn?.(phase),
      onProgressTimeSeconds: (seconds) => {
        sync.videoProgressSeconds = seconds;
        sync.videoProgressUpdatedAtMs = Date.now();
        syncController.reportProgress(channelId, seconds);
        collectDriftSample(ctx, sync);
      },
      loggers,
      onEnd: async () => {
        ctx.logger.log(`[stream:${channelId}] Video ffmpeg ended`);
        // The playlist is kept for a final read, but no more segments arrive.
        markHlsEnded(channelId);
        await handleTrackEnd(ctx, sync, "video", streamManager, syncController);
      },
    });

    const audioPromise = spawnFfmpeg({
      streamType: "audio",
      sourceUrl: item.audioUrl,
      youtubeUrl: item.youtubeUrl,
      formatId: item.audioFormatId,
      rtpHost: rtpTargetHost,
      rtpPort: (audioTransport as any).tuple?.localPort,
      payloadType: (audioProducer as any).rtpParameters?.codecs?.[0]?.payloadType ?? 111,
      ssrc: (audioProducer as any).rtpParameters?.encodings?.[0]?.ssrc || 1,
      bitrate: audioBitrate,
      volume: normalizedVolume,
      syncDelayMs: audioSyncDelayMs,
      debugEnabled: true,
      waitForDownloadComplete: fullDownloadMode,
      expectedDurationSeconds: item.duration,
      notifyReadyForSyncStart: () => markTrackReady(ctx, sync, "AUDIO"),
      waitForSyncStartSignal: syncStartSignal,
      startOffsetSeconds,
      onProgressTimeSeconds: (seconds) => {
        sync.audioProgressSeconds = seconds;
        sync.audioProgressUpdatedAtMs = Date.now();
        collectDriftSample(ctx, sync);
      },
      loggers,
      onEnd: async () => {
        ctx.logger.log(`[stream:${channelId}] Audio ffmpeg ended`);
        await handleTrackEnd(ctx, sync, "audio", streamManager, syncController);
      },
    });

    const results = await Promise.allSettled([videoPromise, audioPromise]);
    const failed = results.find((r) => r.status === "rejected");
    if (failed) {
      if (!sync.syncStartReleased) { sync.syncStartReleased = true; sync.resolveSyncStart?.(); }
      for (const r of results) {
        if (r.status === "fulfilled") { try { r.value.kill(); } catch { /* */ } }
      }
      throw failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason));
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

    {
      const avTimer = setInterval(() => {
        if (!streamManager.isActive(channelId)) { clearInterval(avTimer); return; }
        const vPts = ffmpegVideoProc.getLastPtsSeconds();
        const aPts = ffmpegAudioProc.getLastPtsSeconds();
        // Nur vergleichen, wenn BEIDE Prozesse einen PTS melden. Vorher wurde
        // bei aPts=0 die reine Abspielposition als "Drift" geloggt (77 s,
        // 161 s, 242 s) - Alarm ohne Aussage, und die Regelung reagierte darauf.
        if (vPts <= 0 || aPts <= 0) return;
        const driftMs = Math.round((aPts - vPts) * 1000);
        // Nur noch Debug: diese Zahl vergleicht die zuletzt gemeldeten PTS von
        // ZWEI unabhängigen Prozessen (TS-Muxer vs. WebM-Input) und ist damit
        // nicht die Wahrheit über den Versatz. Gemessen im ausgelieferten
        // HLS-Segment (gemeinsame Zeitbasis) sind es 7-16 ms, während dieser
        // Wert 5-21 s meldete. Verbindlich ist e2e/av-sync-segments.sh.
        ctx.logger.debug(`[stream:${channelId}] [av-sync] process-pts delta=${driftMs}ms (informational)`);
      }, 5000);
    }

    streamManager.startWatchdog(channelId, {
      expectedDurationSeconds: item.duration ?? 0,
      loggers,
      onPrematureExit: async (retryCount) => {
        ctx.logger.error(`[stream:${channelId}] [watchdog] Premature exit — retry ${retryCount}`);
        streamManager.cleanup(channelId);
        try { await syncController.play(channelId); } catch (e) { /* */ }
      },
      onFatalExit: () => {
        ctx.logger.error(`[stream:${channelId}] [watchdog] FATAL: stream died after max retries`);
        queueManager.skip(channelId);
        streamManager.cleanup(channelId);
        syncController.setPlaying(channelId, false);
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
    const msg = error instanceof Error ? error.message : String(error);
    ctx.logger.error(`[startStream] FATAL ERROR for channel ${channelId}:`, msg);
    streamManager.cleanup(channelId);
    syncController.stop(channelId);
    throw new Error(`Stream startup failed: ${msg}`);
  }
};
