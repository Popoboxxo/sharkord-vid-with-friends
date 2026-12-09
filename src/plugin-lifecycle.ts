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

  setQueueManager(qm);
  setStreamManager(sm);
  setSyncController(sc);

  // Register settings. SDK 2: register returns the typed accessor.
  const registeredSettings = await ctx.settings.register([
    {
      key: "videoBitrate",
      name: "Video-Bitrate (kbps)",
      type: "number",
      description: "Video bitrate sent into the voice channel, in kbit/s. Higher values look better and cost more bandwidth per viewer; 1500-4000 is the useful range for 720p-1080p.",
      defaultValue: DEFAULT_SETTINGS.BITRATE_VIDEO,
    },
    {
      key: "audioBitrate",
      name: "Audio-Bitrate (kbps)",
      type: "number",
      description: "Audio bitrate in kbit/s. 96-160 is transparent for speech and most music; higher values only cost bandwidth.",
      defaultValue: DEFAULT_SETTINGS.BITRATE_AUDIO,
    },
    {
      key: "defaultVolume",
      name: "Standard-Lautstärke (%)",
      type: "number",
      description: "Volume in percent that a newly started video begins with (0-100). Every viewer can change it for themselves afterwards with /vid-volume.",
      defaultValue: DEFAULT_SETTINGS.DEFAULT_VOLUME,
    },
    {
      key: "syncMode",
      name: "Synchronisierungs-Modus",
      type: "enum",
      description: 'How playback is kept in sync. "Server-Streaming" sends one encoded stream to everyone. "Client-Sync" lets each viewer follow the timeline with their own player - smoother on weak connections, but every viewer loads the source itself.',
      defaultValue: DEFAULT_SETTINGS.SYNC_MODE,
      options: [
        { value: "server", label: "Server-Streaming (Standard)" },
        { value: "client", label: "Client-Sync (Hybrid/YouTube Player)" },
      ],
    },
    {
      key: "fullDownloadMode",
      name: "Full-Download-Modus",
      type: "boolean",
      description: "When enabled the whole video is downloaded before playback starts. This avoids buffering hiccups on the way but delays the start by the download time.",
      defaultValue: false,
    },
    {
      key: "showPlayerStats",
      name: "Statuszeile im Player",
      type: "boolean",
      description:
        "Shows a small line in the player corner with resolution, frame rate and position (for example \"1920x1080 · 60 fps · 0:12\"). Turn it off for an untouched picture.",
      defaultValue: true,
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
    {
      key: "lowLatency",
      name: "Niedrige Latenz (1-s-Segmente erzwingen)",
      type: "boolean",
      description:
        "Only affects the viewer player, and only in Transcode mode: forces a 1 s keyframe grid so HLS segments really are 1 s long (lowest latency, more CPU). In Copy mode it does nothing: segments can only end on a keyframe of the source, so a YouTube source with an ~8 s GOP yields ~8 s segments no matter what. Has no effect on the voice channel stream.",
      defaultValue: false,
    },
    // Migration note: the plugin's own `debugMode` setting is gone. SDK 2
    // diagnostics always go through ctx.logger.debug and the host does the
    // filtering (no per-plugin setting needed). A stale `debugMode` row in the
    // host DB is simply ignored.
    {
      key: "githubToken",
      name: "GitHub Token (for bug reports)",
      type: "string",
      description: 'Token used by /vid-bug-report to file an issue. A fine-grained token with the "Issues" write permission on the repository is enough. Leave empty to disable bug reporting from chat.',
      defaultValue: "",
    },
  ] as const);

  setSettingsAccessor({ get: (key) => registeredSettings.get(key as never) });

  // Register commands. SDK 2: `ctx.commands.register({ name, executes })`.
  registerPlayCommand(ctx, qm, sc);
  registerQueueCommand(ctx, qm);
  registerSkipCommand(ctx, sc, sm);
  registerRemoveCommand(ctx, qm);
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

  ctx.logger.log(`[${PLUGIN_NAME}] Unloaded.`);
};
