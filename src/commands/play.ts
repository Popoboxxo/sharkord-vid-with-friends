/**
 * /watch <url|query> — Play a YouTube video in the voice channel.
 *
 * If a video is already playing, adds to queue instead.
 * Supports YouTube URLs, youtu.be short links, and search queries.
 *
 * REQ-053: Bot sofort zum Channel joinen + LOADING-Anzeige
 *
 * Weiter schauen: when the same video was watched before, the reply suggests
 * continuing at the saved position instead of starting at 0.
 *
 * Referenced by: REQ-001, REQ-004, REQ-053
 */
import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import { errorMessage } from "../utils/error";
import type { QueueManager } from "../queue/queue-manager";
import type { SyncController } from "../sync/sync-controller";
import { isYouTubeUrl, resolveVideo } from "../stream/yt-dlp";
import { redactUrl } from "../utils/log-redact";
import type { ResumeStore } from "../usecases/resume-store";
import { videoKeyFor } from "../usecases/video-key";
import { formatDurationClock } from "../utils/time-format";
import { notifyPlaybackFailure, type MessageSender } from "./notify";

type PluginContextLike = {
  commands: {
    register: <TArgs = void>(command: {
      name: string;
      description?: string;
      args?: TCommandArg[];
      ephemeral?: boolean;
      executes: (invoker: TInvokerContext, args: TArgs) => Promise<unknown>;
    }) => void;
  };
  logger: {
    log: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    debug: (...args: unknown[]) => void;
  };
  /** SDK 2: post a plugin message into a channel (absent in old hosts). */
  messages?: MessageSender;
};

export type PlayCommandDeps = {
  queueManager: QueueManager;
  syncController: SyncController;
  /** Optional: offers "Weiter bei 12:34?" for a known video. */
  resumeStore?: ResumeStore;
};

export const registerPlayCommand = (
  ctx: PluginContextLike,
  queueManager: QueueManager,
  syncController: SyncController,
  resumeStore?: ResumeStore
): void => {
  ctx.commands.register<{ query: string }>({
    name: "vid-watch",
    ephemeral: false,
    description: "Play a YouTube video in the voice channel",
    args: [
      {
        name: "query",
        description: "YouTube URL or search query (append --from-start to ignore a saved position)",
        type: "string",
        required: true,
      },
    ],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) {
        throw new Error("You must be in a voice channel to watch videos.");
      }

      if (!args.query || !args.query.trim()) {
        throw new Error("Please provide a YouTube URL or search query.");
      }

      // `--from-start` (also `restart`) ignores the saved position of this video.
      let query = args.query.trim();
      let fromStart = false;
      const flag = /\s--(?:(from-start)|(restart))\s*$/i.exec(query);
      if (flag) {
        fromStart = true;
        query = query.slice(0, flag.index).trim();
      }

      // REQ-004: while something plays, a new request joins the queue; the
      // active stream (REQ-035: one stream per channel) keeps running.
      const queuedBehindActive = syncController.isPlaying(channelId);

      let sourceUrl = query;
      const queryDisplay = query;

      // Convert plain search terms to yt-search format
      if (!isYouTubeUrl(sourceUrl) && !/^https?:\/\//.test(sourceUrl)) {
        sourceUrl = `ytsearch:${sourceUrl}`;
      }

      // REQ-053-A: Sofortiger Channel-Join mit LOADING-Anzeige
      // TODO(sdk2): `ctx.actions.voice.join` existiert in SDK 2 (Sharkord v0.0.33)
      // nicht mehr. Der Host joint die Voice-Runtime über die Stream-Registrierung
      // in services/streaming.ts. Dieser Probe bleibt als No-Op für alte Hosts.
      try {
        const joinFn = (
          ctx as { actions?: { voice?: { join?: (channelId: number) => Promise<void> | void } } }
        ).actions?.voice?.join;
        if (typeof joinFn === "function") {
          await Promise.resolve(joinFn(channelId));
          ctx.logger.log(`[watch] Bot joined channel ${channelId}`);
        }
      } catch (joinErr) {
        const joinErrorMsg = joinErr instanceof Error ? joinErr.message : String(joinErr);
        ctx.logger.error(`[watch] Failed to join voice channel:`, joinErrorMsg);
        throw new Error(`Bot could not join the voice channel — check permissions. (${joinErrorMsg})`);
      }

      ctx.logger.log(`[watch] Resolving: ${sourceUrl}`);

      const fail = (reason: string) =>
        notifyPlaybackFailure({
          messages: ctx.messages,
          invoker,
          label: queryDisplay,
          reason,
          logger: ctx.logger,
        });

      // REQ-046/UX: Resolve and stream entirely in background — return immediately so the user
      // gets instant feedback without waiting 5–15s for yt-dlp to resolve the video.
      (async () => {
        let resolved;
        try {
          resolved = await resolveVideo(sourceUrl, {
            log: (...m) => ctx.logger.log(...m),
            debug: (...m) => ctx.logger.debug(...m),
            error: (...m) => ctx.logger.error(...m),
          });
          ctx.logger.log(`[watch] Resolved: "${resolved.title}" (${resolved.duration}s)`);
          // CDN URLs are signed/tokenized: log lengths and host only, never the query.
          ctx.logger.debug(`[watch] Video URL: ${redactUrl(resolved.streamUrl)}`);
          ctx.logger.debug(`[watch] Audio URL: ${redactUrl(resolved.audioUrl)}`);
        } catch (err) {
          ctx.logger.error(`[watch] Failed to resolve video:`, err);
          await fail(errorMessage(err));
          return;
        }

        if (!resolved.streamUrl) {
          ctx.logger.error(`[watch] No stream URL found for: ${sourceUrl}`);
          await fail("keine Stream-URL gefunden");
          return;
        }

        const item = {
          id: crypto.randomUUID(),
          query: args.query,
          title: resolved.title,
          youtubeUrl: resolved.youtubeUrl,
          streamUrl: resolved.streamUrl,
          audioUrl: resolved.audioUrl || resolved.streamUrl,
          videoFormatId: resolved.videoFormatId,
          audioFormatId: resolved.audioFormatId,
          duration: resolved.duration,
          thumbnail: resolved.thumbnail,
          addedBy: invoker.userId,
          addedAt: Date.now(),
        };

        queueManager.add(channelId, item);

        // Still playing by the time the resolve finished: the item waits in
        // the queue; the host and the running stream are left untouched.
        if (syncController.isPlaying(channelId)) {
          const size = queueManager.getState(channelId).size;
          ctx.logger.log(`[watch] Queued: "${resolved.title}" (position ${size})`);
          return;
        }

        // The user who started playback is the host and keeps the controls.
        syncController.setHostUserId(channelId, invoker.userId);

        try {
          await syncController.play(channelId);
        } catch (err) {
          const errorMsg = errorMessage(err);
          ctx.logger.error(`[watch] Failed to start stream:`, errorMsg);
          queueManager.remove(channelId, 1);
          syncController.setPlaying(channelId, false);
          syncController.setHostUserId(channelId, null);
          await fail(errorMsg);
        }
      })();

      // REQ-053-B: LOADING-Indikator bis echtes Stream-Starten
      // Sofort nach Join: "🔄 Loading..." für sofortige visuelle Rückmeldung
      const isSearch = sourceUrl.startsWith("ytsearch:");
      const loading = queuedBehindActive
        ? (isSearch
            ? `🔄 Searching for "${queryDisplay}" and adding it to the queue...`
            : `🔄 Loading video and adding it to the queue...`)
        : (isSearch
            ? `🔄 Searching for "${queryDisplay}"...`
            : `🔄 Loading video...`);

      // Weiter schauen: the same video watched before resumes at its saved
      // position (the sync controller applies it when the stream starts).
      const previous = fromStart ? null : resumeStore?.get(videoKeyFor(query));
      if (previous && previous.position > 0) {
        return `${loading}\nResuming at ${formatDurationClock(previous.position)}`;
      }
      return fromStart ? `${loading}\nStarting from the beginning.` : loading;
    },
  });
};
