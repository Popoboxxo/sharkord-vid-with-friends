/**
 * /vid-resume — Resume a paused stream.
 *
 * Two jobs:
 * - resume a paused stream (announced once: "Fortgesetzt von X")
 * - after a re-add of a known video, continue where the last watch stopped
 *   (`/vid-resume` answers the "Weiter bei 12:34?" prompt).
 *
 * Referenced by: REQ-034
 */
import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import type { SyncController } from "../sync/sync-controller";
import { hostOnlyError } from "./guards";
import type { AttributionTracker } from "../usecases/attribution";
import type { ResumeStore } from "../usecases/resume-store";
import type { QueueManager } from "../queue/queue-manager";
import { formatDurationClock } from "../utils/time-format";
import { videoKeyFor } from "../usecases/video-key";

type StreamControlLike = {
  resumeChannelStream: (channelId: number) => boolean;
  isActive?: (channelId: number) => boolean;
};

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
};

export type ResumeCommandDeps = {
  syncController: SyncController;
  streamControl?: StreamControlLike;
  attribution?: AttributionTracker;
  userName?: (userId: number) => string;
  /** Optional: continue the current queue item at its saved position. */
  resumeStore?: ResumeStore;
  queueManager?: QueueManager;
};

export const registerResumeCommand = (
  ctx: PluginContextLike,
  syncController: SyncController,
  streamControl?: StreamControlLike,
  attribution?: AttributionTracker,
  userName?: (userId: number) => string,
  resumeStore?: ResumeStore,
  queueManager?: QueueManager
): void => {
  const deps: ResumeCommandDeps = {
    syncController,
    streamControl,
    attribution,
    userName,
    resumeStore,
    queueManager,
  };
  const nameOf = (userId: number): string => deps.userName?.(userId) ?? `User ${userId}`;

  ctx.commands.register({
    name: "vid-resume",
    ephemeral: false,
    description: "Resume a paused video (or continue the current video where you stopped)",
    executes: async (invoker) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) {
        throw new Error("You must be in a voice channel to resume.");
      }

      const hostError = hostOnlyError(syncController, invoker, channelId);
      if (hostError) return hostError;

      const isPlaying = syncController.isPlaying(channelId);
      const hasActiveStream = streamControl?.isActive?.(channelId) ?? false;
      if (!isPlaying && !hasActiveStream) {
        return "Nothing is currently playing.";
      }

      // Weiter schauen: no pause pending, but a saved position for this video.
      if (!syncController.isPaused(channelId) && resumeStore && queueManager) {
        const current = queueManager.getCurrent(channelId);
        const saved = current ? resumeStore.get(videoKeyFor(current.query)) : null;
        if (saved && saved.position > 0) {
          const result = syncController.seek(channelId, saved.position);
          if (result.ok) {
            await resumeStore.clear(videoKeyFor(current!.query));
            return `Weiter bei ${formatDurationClock(saved.position)}.`;
          }
        }
      }

      if (!syncController.isPaused(channelId)) {
        return "No paused video to resume.";
      }

      const resumed = streamControl?.resumeChannelStream(channelId) ?? true;
      syncController.setPaused(channelId, false);
      const line = attribution?.attribute(channelId, "resume", invoker.userId, nameOf(invoker.userId));
      const announcement = line ? ` ${line}` : "";

      if (!resumed) {
        // The pause was only remembered while the video was loading, so there
        // is nothing to resume yet. Clearing the flag is the whole job.
        return `Playback will start normally when the video is ready.${announcement}`;
      }

      return `Resumed playback.${announcement}`;
    },
  });
};
