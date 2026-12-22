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
import { registerCookiesCommand } from "./commands/cookies";
import { registerInstallDepsCommand } from "./commands/install-deps";
import { defaultFfmpegSha256, defaultFfmpegUrl, defaultYtDlpSha256, defaultYtDlpUrl } from "./services/dependency-install";
import { registerDebugCacheCommand } from "./commands/debug_cache";
import { registerBugReportCommand } from "./commands/bug-report";
import { registerScheduleCommand } from "./commands/schedule";
import { registerVoteCommand } from "./commands/vote";
import { registerMarkerCommands } from "./commands/markers";
import { registerTalkCommand } from "./commands/talk";
import { applyCookiesSetting } from "./services/ytdlp-cookies";
import { setFfmpegPathOverride } from "./stream/ffmpeg-utils";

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
  extractRuntimeSettingOverrides,
} from "./utils/settings";
import {
  setQueueManager,
  setStreamManager,
  setSyncController,
  setCoWatching,
  queueManager,
  streamManager,
  syncController,
  coWatching,
} from "./utils/plugin-state";
import { handleVoiceRuntimeClosed } from "./handlers/voice-runtime";
import { startStream, cancelPendingStart } from "./services/streaming";
import { extractYouTubeId } from "./stream/ffmpeg-utils";
import { downloadCacheKey, hasCompletedDownload, sweepDownloadCache, clearDownloadCache } from "./stream/download-cache";
import { CoWatching } from "./usecases/co-watching";
import { defaultResolve } from "./usecases/playback";
import { resolvePluginStorage } from "./usecases/storage";
import { DEFAULT_TALK_SECONDS } from "./usecases/talk-timer";
import { videoKeyFor } from "./usecases/video-key";

let stopCoWatchingRunner: (() => void) | null = null;
let unsubscribeProgress: (() => void) | null = null;
let unsubscribeCheckpoint: (() => void) | null = null;

const numberSetting = (ctx: PluginContext, key: string, fallback: number): number => {
  const raw = Number(getSettingValue(ctx, key));
  return Number.isFinite(raw) ? raw : fallback;
};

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
    cancelPendingStart(channelId);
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
        "copy = H.264 passthrough (source profile/level is declared, no encoder in the path); transcode = libx264 re-encode (CPU-heavy, was the default). Copy is the default because the 1080p60 transcode cannot hold realtime: measured A/V drift grew to 15-50 s.",
      defaultValue: "copy",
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
      name: "GitHub-Token (fuer Bugreports)",
      type: "string",
      description: 'Token fuer /vid-bugreport: legt Issues an. Ein fein granuliertes Token mit Schreibrecht "Issues" auf dem Repository genuegt. Leer lassen, um Bugreports aus dem Chat zu deaktivieren.',
      defaultValue: "",
    },
    {
      key: "voteDuration",
      name: "Abstimmungsdauer (Sekunden)",
      type: "number",
      description: "How long a /vid-vote poll stays open before the winner starts automatically. 60 s is a good default; 10-600 is a sensible range.",
      defaultValue: 60,
    },
    {
      key: "talkPauseSeconds",
      name: "Plauderpause (Sekunden)",
      type: "number",
      description: "Default length of /vid-talk: the video pauses for this long and then resumes by itself. 120 s is a good default for a short conversation.",
      defaultValue: DEFAULT_TALK_SECONDS,
    },
    {
      key: "youtubeCookies",
      name: "YouTube-Cookies (Netscape-Export oder Cookie-Zeile)",
      type: "secret",
      description:
        "Cookies fuer yt-dlp direkt in den Einstellungen pflegen statt eine Datei auf dem Server zu ersetzen. Entweder ein Netscape-Export (mehrzeilig oder mit \\n) oder die Cookie-Zeile aus den Browser-DevTools ('name=value; anderes=value') - wird automatisch nach Netscape fuer .youtube.com umgewandelt. Leer = aus (dann greift die Datei auf dem Server). /vid-cookies clear loescht die Datei.",
      defaultValue: "",
    },
    {
      key: "ffmpegPath",
      name: "ffmpeg-Pfad (Override)",
      type: "string",
      description: "Optionaler fester Pfad zu ffmpeg. Leer = automatisch: vom Plugin installiertes bin/ffmpeg, dann FFMPEG_PATH, dann PATH.",
      defaultValue: "",
    },
    {
      key: "ffmpegTimeoutMin",
      name: "Download-Timeout (Minuten)",
      type: "number",
      description: "Maximale Wartezeit pro Download in /vid-install-deps. Werte ausserhalb 1-60 fallen auf 10 zurueck.",
      defaultValue: 10,
    },
    {
      key: "dependencyInstall",
      name: "Dependencies installieren (Freigabe)",
      type: "string",
      description:
        'Sicherheitsfreigabe fuer /vid-install-deps: exakt "install" eintragen und den Befehl als Admin ausfuehren. Das Plugin laedt ffmpeg und yt-dlp von den unten hinterlegten URLs, prueft HTTPS, SHA-256 und den Testlauf (-version) und legt sie im Plugin-Datenordner unter bin/ ab. Nach Erfolg wird dieses Feld automatisch geleert.',
      defaultValue: "",
    },
    {
      key: "ffmpegDownloadUrl",
      name: "ffmpeg Download-URL (empfohlen)",
      type: "string",
      description: "Empfohlene, gepinnte Download-URL fuer ffmpeg (Standard passt zur Plattform des Servers).",
      defaultValue: defaultFfmpegUrl(),
    },
    {
      key: "ffmpegDownloadSha256",
      name: "ffmpeg SHA-256",
      type: "string",
      description: "Erwartete SHA-256 der ffmpeg-Datei. Nur aendern, wenn du der neuen Quelle vertraust; ohne passenden Hash wird nichts geschrieben.",
      defaultValue: defaultFfmpegSha256(),
    },
    {
      key: "ytDlpDownloadUrl",
      name: "yt-dlp Download-URL (empfohlen)",
      type: "string",
      description: "Empfohlene, gepinnte Download-URL fuer yt-dlp (Standard passt zur Plattform des Servers).",
      defaultValue: defaultYtDlpUrl(),
    },
    {
      key: "ytDlpDownloadSha256",
      name: "yt-dlp SHA-256",
      type: "string",
      description: "Erwartete SHA-256 der yt-dlp-Datei. Nur aendern, wenn du der neuen Quelle vertraust; ohne passenden Hash wird nichts geschrieben.",
      defaultValue: defaultYtDlpSha256(),
    },
  ] as const);

  setSettingsAccessor({ get: (key) => registeredSettings.get(key as never) });
  // Cookies aus der Plugin-Einstellung anwenden (Admin pflegt sie im
  // Settings-Tab statt eine Datei auf dem Stack zu ersetzen).
  {
    const applied = applyCookiesSetting(resolveEffectiveSettings(ctx).youtubeCookies);
    if (!applied.ok) ctx.logger.error(`[sharkord-vid-with-friends] YouTube-Cookies aus den Einstellungen ungueltig: ${applied.error}`);
    else if (applied.entries > 0) ctx.logger.log(`[sharkord-vid-with-friends] YouTube-Cookies aus den Einstellungen aktiv (${applied.entries} Eintraege)`);
  }
  setFfmpegPathOverride(resolveEffectiveSettings(ctx).ffmpegPath);
  // REQ-018-C: the configured default volume applies to channels that have not
  // set an explicit volume yet.
  sc.setDefaultVolume(resolveEffectiveSettings(ctx).defaultVolume);

  // ---- Co-watching: schedule, resume positions, votes, markers, talk pause ----
  // Persistence goes through the host's plugin storage, so a scheduled film
  // night survives a server restart. The runner fires due schedules and closes
  // expired votes once a second.
  const cowatch = new CoWatching(
    resolvePluginStorage(ctx as { storage?: Parameters<typeof resolvePluginStorage>[0]["storage"] }),
    {
      queueManager: qm,
      syncController: sc,
      resolve: defaultResolve,
      loggers: {
        log: (...m) => ctx.logger.log(...m),
        debug: (...m) => ctx.logger.debug(...m),
        error: (...m) => ctx.logger.error(...m),
      },
    },
    {
      announce: (channelId, text) => {
        const messages = (ctx as { messages?: { send: (channelId: number, content: string) => Promise<unknown> } }).messages;
        if (!messages) return;
        void messages
          .send(channelId, text)
          .catch((err: unknown) => ctx.logger.error(`[cowatch] Could not post to channel ${channelId}:`, err));
      },
    }
  );
  setCoWatching(cowatch);
  await cowatch.restore();
  if (stopCoWatchingRunner) stopCoWatchingRunner();
  stopCoWatchingRunner = cowatch.startRunner();

  // Position memory: the sync controller asks the resume store where a video
  // starts (play, skip, auto-advance, vote winner - one place for all of them).
  sc.setStartOffsetResolver((_channelId, item) => cowatch.resume.resumeAt(videoKeyFor(item.query), item.duration));

  // Save the position of the running video for "Weiter schauen" as it plays.
  const savePosition = (channelId: number, position: number): void => {
    const current = qm.getCurrent(channelId);
    if (!current) return;
    void cowatch.resume.save(videoKeyFor(current.query), current.title, position, current.duration);
  };
  const lastSaved = new Map<string, number>();
  unsubscribeProgress?.();
  unsubscribeProgress = sc.onProgress((channelId, position) => {
    // Keyed by the queue entry: a new video (or a seek back) starts its own
    // counter instead of inheriting the previous one's high-water mark.
    const entryId = qm.getCurrent(channelId)?.id ?? "";
    const key = `${channelId}:${entryId}`;
    const previous = lastSaved.get(key) ?? 0;
    // Every 5 s is enough for a resume prompt and keeps the storage writes low.
    if (position - previous < 5) return;
    lastSaved.set(key, position);
    savePosition(channelId, position);
  });

  // Pause, stop and end of video discard the position - save it first.
  unsubscribeCheckpoint?.();
  unsubscribeCheckpoint = sc.onCheckpoint((channelId, position, reason) => {
    const current = qm.getCurrent(channelId);
    if (!current) return;
    const key = videoKeyFor(current.query);
    if (reason === "end") {
      // The video finished: it starts over next time, so drop the entry.
      void cowatch.resume.clear(key);
      return;
    }
    void cowatch.resume.save(key, current.title, position, current.duration);
  });

  // Register commands. SDK 2: `ctx.commands.register({ name, executes })`.
  // Display names for the "Pausiert von X" lines, cached once at load and
  // refreshed on a miss; the id is the fallback, never a broken line.
  const userNames = new Map<number, string>();
  const usersApi = (ctx as { users?: { list: () => Promise<Array<{ id: number; name: string }>> } }).users;
  if (usersApi) {
    try {
      for (const user of await usersApi.list()) userNames.set(user.id, user.name);
    } catch (err) {
      ctx.logger.debug(`[cowatch] Could not load user names:`, err);
    }
  }
  const userName = (userId: number): string => userNames.get(userId) ?? `User ${userId}`;

  registerPlayCommand(ctx, qm, sc, cowatch.resume);
  registerQueueCommand(ctx, qm);
  registerSkipCommand(ctx, sc, sm, cowatch.attribution, userName);
  registerRemoveCommand(ctx, qm, sc);
  registerStopCommand(ctx, sc, sm);
  registerNowPlayingCommand(ctx, qm);
  registerHistoryCommand(ctx, qm);
  registerPauseCommand(ctx, sc, sm, cowatch.attribution, userName);
  registerResumeCommand(ctx, sc, sm, cowatch.attribution, userName, cowatch.resume, qm);
  registerVolumeCommand(ctx, sc);
  registerCookiesCommand(ctx as never);
  registerInstallDepsCommand(ctx as never, registeredSettings as never);
  registerScheduleCommand(ctx, cowatch.schedule);
  registerVoteCommand(ctx, {
    voteManager: cowatch.votes,
    getDurationSeconds: () => numberSetting(ctx, "voteDuration", 60),
  });
  registerMarkerCommands(ctx, cowatch.markers, sc);
  registerTalkCommand(ctx, {
    syncController: sc,
    streamControl: sm,
    talkTimer: cowatch.talk,
    getDefaultSeconds: () => numberSetting(ctx, "talkPauseSeconds", DEFAULT_TALK_SECONDS),
  });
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
    if (overrides.ffmpegPath !== undefined) setFfmpegPathOverride(overrides.ffmpegPath);
    if (overrides.youtubeCookies !== undefined) {
      const applied = applyCookiesSetting(overrides.youtubeCookies);
      if (!applied.ok) ctx.logger.error(`[sharkord-vid-with-friends] YouTube-Cookies aus den Einstellungen ungueltig: ${applied.error}`);
      else ctx.logger.log(`[sharkord-vid-with-friends] YouTube-Cookies aktualisiert (${applied.entries} Eintraege)`);
    }
    previousSettingsSnapshot = logSettingsSnapshot(ctx, "setting:set", payload, previousSettingsSnapshot);
  });

  // No polling: the SDK 2 `setting:set` event carries { key, value } for every
  // change, and the handler above already applies and logs it.

  ctx.events.on("voice:runtime_closed", handleVoiceRuntimeClosed(ctx));

  ctx.logger.log(`[${PLUGIN_NAME}] Loaded successfully.`);
};

export const onUnload = (ctx: UnloadPluginContext): void => {
  ctx.logger.log(`[${PLUGIN_NAME}] Unloading...`);

  setSettingsAccessor(null);
  setRuntimeSettingsOverrides({});

  if (stopCoWatchingRunner) { stopCoWatchingRunner(); stopCoWatchingRunner = null; }
  unsubscribeProgress?.();
  unsubscribeProgress = null;
  unsubscribeCheckpoint?.();
  unsubscribeCheckpoint = null;
  coWatching?.dispose();

  streamManager.cleanupAll();
  syncController.cleanupAll();
  clearDownloadCache();

  ctx.logger.log(`[${PLUGIN_NAME}] Unloaded.`);
};