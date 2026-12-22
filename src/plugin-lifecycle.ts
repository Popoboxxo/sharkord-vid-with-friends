/**
 * Plugin lifecycle — onLoad and onUnload.
 *
 * Referenced by: REQ-014, REQ-015, REQ-016, REQ-017, REQ-018
 */
import { QueueManager } from "./queue/queue-manager";
import { StreamManager } from "./stream/stream-manager";
import { SyncController } from "./sync/sync-controller";

import { registerPlayCommand } from "./commands/play";
import { registerQueueCommand } from "./commands/queue";
import { registerSkipCommand } from "./commands/skip";
import { registerRemoveCommand } from "./commands/remove";
import { registerStopCommand } from "./commands/stop";
import { registerNowPlayingCommand } from "./commands/nowplaying";
import { registerHistoryCommand } from "./commands/history";
import { registerPauseCommand } from "./commands/pause";
import { registerResumeCommand } from "./commands/resume";
import { registerVolumeCommand } from "./commands/volume";
import { registerDebugCacheCommand } from "./commands/debug_cache";
import { registerBugReportCommand } from "./commands/bug-report";

import { DEFAULT_SETTINGS, PLUGIN_NAME } from "./utils/constants";
import type { UnloadPluginContext } from "@sharkord/plugin-sdk";
import type { PluginContext } from "./utils/settings";
import {
  setSettingsAccessor,
  setRuntimeSettingsOverrides,
  runtimeSettingsOverrides,
  logSettingsSnapshot,
  resolveEffectiveSettings,
  getSettingValue,
  toSettingsSnapshot,
  diffSettingsSnapshot,
  extractRuntimeSettingOverrides,
} from "./utils/settings";
import {
  setQueueManager,
  setStreamManager,
  setSyncController,
  queueManager,
  streamManager,
  syncController,
} from "./utils/plugin-state";
import { handleVoiceRuntimeClosed } from "./handlers/voice-runtime";
import { startStream } from "./services/streaming";
import { extractYouTubeId } from "./stream/ffmpeg-utils";
import { downloadCacheKey, hasCompletedDownload, sweepDownloadCache, clearDownloadCache } from "./stream/download-cache";

let settingsWatcher: ReturnType<typeof setInterval> | null = null;

export const onLoad = async (ctx: PluginContext): Promise<void> => {
  ctx.logger.log(`[${PLUGIN_NAME}] Loading...`);

  setSettingsAccessor(null);
  setRuntimeSettingsOverrides({});

  const qm = new QueueManager();
  const sm = new StreamManager();
  const sc = new SyncController(qm, async (channelId, item, startOffsetSeconds) => {
    await startStream(ctx, channelId, item, sm, sc, startOffsetSeconds ?? 0);
  });
  // Seek = restart the pipeline at the target position. Registered here because
  // only this wiring owns both the stream manager and the start function.
  sc.setSeekHandler((channelId, positionSeconds) => {
    void sc.restartAt(channelId, positionSeconds).catch((err: unknown) => {
      ctx.logger.error(`[seek] Failed to restart stream at ${positionSeconds}s:`, err);
    });
  });
  // Real end of playback (queue exhausted / skipped last item) tears the
  // pipeline down; the controller only tracks state.
  sc.setStopHandler((channelId) => {
    sm.cleanup(channelId);
    sweepDownloadCache();
  });
  // A live volume change restarts the pipeline; only do that when the item's
  // download is cached (instant restart), otherwise it applies next video.
  sc.setRestartCheapCheck((channelId) => {
    const current = qm.getCurrent(channelId);
    if (!current) return false;
    const settings = resolveEffectiveSettings(ctx);
    const videoId = extractYouTubeId(current.youtubeUrl || "");
    const videoFormat = settings.fullDownloadMode || settings.videoPipelineMode === "copy"
      ? current.videoFormatId
      : undefined;
    const audioFormat = settings.fullDownloadMode ? current.audioFormatId : undefined;
    return hasCompletedDownload(downloadCacheKey("video", videoId, videoFormat))
      && hasCompletedDownload(downloadCacheKey("audio", videoId, audioFormat));
  });

  setQueueManager(qm);
  setStreamManager(sm);
  setSyncController(sc);

  // Register settings. SDK 2: register returns the typed accessor.
  const registeredSettings = await ctx.settings.register([
    {
      key: "videoBitrate",
      name: "Video-Bitrate (kbps)",
      type: "number",
      description: "Controls video quality for RTP streaming. [REQ-018-A]",
      defaultValue: DEFAULT_SETTINGS.BITRATE_VIDEO,
    },
    {
      key: "audioBitrate",
      name: "Audio-Bitrate (kbps)",
      type: "number",
      description: "Controls audio quality for RTP streaming. [REQ-018-B]",
      defaultValue: DEFAULT_SETTINGS.BITRATE_AUDIO,
    },
    {
      key: "defaultVolume",
      name: "Standard-Lautstärke (%)",
      type: "number",
      description: "Default playback volume when a new video starts. [REQ-018-C]",
      defaultValue: DEFAULT_SETTINGS.DEFAULT_VOLUME,
    },
    {
      key: "fullDownloadMode",
      name: "Full-Download-Modus",
      type: "boolean",
      description: "Fully download before playback starts. [REQ-036]",
      defaultValue: false,
    },
    {
      key: "videoPipelineMode",
      name: "Video-Pipeline",
      type: "enum",
      description:
        "transcode = libx264 (Baseline 3.1, CPU-heavy); copy = H.264 passthrough with the producer declaring the source profile/level.",
      defaultValue: "transcode",
      options: [
        { value: "transcode", label: "Transcode (libx264, Baseline)" },
        { value: "copy", label: "Copy (Passthrough, Quell-Profil)" },
      ],
    },
    // Migration note: the plugin's own `debugMode` setting is gone. SDK 2
    // diagnostics always go through ctx.logger.debug and the host does the
    // filtering (no per-plugin setting needed). A stale `debugMode` row in the
    // host DB is simply ignored.
    {
      key: "githubToken",
      name: "GitHub Token (for bug reports)",
      type: "string",
      description: "Personal Access Token for posting bug reports. [REQ-041]",
      defaultValue: "",
    },
  ] as const);

  setSettingsAccessor({ get: (key) => registeredSettings.get(key as never) });
  // REQ-018-C: the configured default volume applies to channels that have not
  // set an explicit volume yet.
  sc.setDefaultVolume(resolveEffectiveSettings(ctx).defaultVolume);

  // Register commands. SDK 2: `ctx.commands.register({ name, executes })`.
  registerPlayCommand(ctx, qm, sc);
  registerQueueCommand(ctx, qm);
  registerSkipCommand(ctx, sc, sm);
  registerRemoveCommand(ctx, qm, sc);
  registerStopCommand(ctx, sc, sm);
  registerNowPlayingCommand(ctx, qm);
  registerHistoryCommand(ctx, qm);
  registerPauseCommand(ctx, sc, sm);
  registerResumeCommand(ctx, sc, sm);
  registerVolumeCommand(ctx, sc);
  // The command modules read settings through `settings.get`, which SDK 2 only
  // offers on the object returned by `settings.register` (already bound above).
  const settingsAwareCtx = {
    ...ctx,
    settings: { get: (key: string) => getSettingValue(ctx, key) },
    logger: ctx.logger,
  };
  registerDebugCacheCommand(settingsAwareCtx);
  registerBugReportCommand(settingsAwareCtx);

  let previousSettingsSnapshot = logSettingsSnapshot(ctx, "plugin:loaded");

  ctx.events.on("setting:set", (payload) => {
    const overrides = extractRuntimeSettingOverrides(payload);
    setRuntimeSettingsOverrides({ ...runtimeSettingsOverrides, ...overrides });
    sc.setDefaultVolume(resolveEffectiveSettings(ctx).defaultVolume);
    previousSettingsSnapshot = logSettingsSnapshot(ctx, "setting:set", payload, previousSettingsSnapshot);
  });

  if (settingsWatcher) { clearInterval(settingsWatcher); settingsWatcher = null; }
  settingsWatcher = setInterval(() => {
    const currentSnapshot = toSettingsSnapshot(resolveEffectiveSettings(ctx));
    const changes = diffSettingsSnapshot(previousSettingsSnapshot, currentSnapshot);
    if (changes.length > 0) {
      previousSettingsSnapshot = logSettingsSnapshot(ctx, "settings:detected", { source: "poll" }, previousSettingsSnapshot);
    }
  }, 2000);

  ctx.events.on("voice:runtime_closed", handleVoiceRuntimeClosed(ctx));

  ctx.logger.log(`[${PLUGIN_NAME}] Loaded successfully.`);
};

export const onUnload = (ctx: UnloadPluginContext): void => {
  ctx.logger.log(`[${PLUGIN_NAME}] Unloading...`);

  setSettingsAccessor(null);
  setRuntimeSettingsOverrides({});

  if (settingsWatcher) { clearInterval(settingsWatcher); settingsWatcher = null; }

  streamManager.cleanupAll();
  syncController.cleanupAll();
  clearDownloadCache();

  ctx.logger.log(`[${PLUGIN_NAME}] Unloaded.`);
};
