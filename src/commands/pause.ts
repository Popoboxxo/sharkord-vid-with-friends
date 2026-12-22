/**
 * /vid-pause — Toggle pause/resume of the current stream.
 *
 * Announces who paused ("Pausiert von X") once; a repeated pause by the same
 * user stays silent.
 *
 * Referenced by: REQ-013
 */
import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import type { SyncController } from "../sync/sync-controller";
import { hostOnlyError } from "./guards";
import type { AttributionTracker } from "../usecases/attribution";

type StreamControlLike = {
  pauseChannelStream: (channelId: number) => boolean;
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

export type PauseCommandDeps = {
  syncController: SyncController;
  streamControl?: StreamControlLike;
  /** Optional: names the user in the announcement. */
  attribution?: AttributionTracker;
  /** Resolve a user id to a display name; falls back to the id. */
  userName?: (userId: number) => string;
};

const nameOf = (deps: PauseCommandDeps, userId: number): string =>
  deps.userName?.(userId) ?? `User ${userId}`;

export const registerPauseCommand = (
  ctx: PluginContextLike,
  syncController: SyncController,
  streamControl?: StreamControlLike,
  attribution?: AttributionTracker,
  userName?: (userId: number) => string
): void => {
  const deps: PauseCommandDeps = { syncController, streamControl, attribution, userName };

  ctx.commands.register({
    name: "vid-pause",
    ephemeral: false,
    description: "Pause or resume the current video",
    executes: async (invoker) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) {
        throw new Error("You must be in a voice channel to pause.");
      }

      const hostError = hostOnlyError(syncController, invoker, channelId);
      if (hostError) return hostError;

      const isPlaying = syncController.isPlaying(channelId);
      const hasActiveStream = streamControl?.isActive?.(channelId) ?? false;
      if (!isPlaying && !hasActiveStream) {
        return "Nothing is currently playing.";
      }

      const currentlyPaused = syncController.isPaused(channelId);
      if (currentlyPaused) {
        const resumed = streamControl?.resumeChannelStream(channelId) ?? true;
        if (!resumed) {
          throw new Error("Could not resume stream: no active stream resources found.");
        }
        syncController.setPaused(channelId, false);
        const line = attribution?.attribute(channelId, "resume", invoker.userId, nameOf(deps, invoker.userId));
        return line ? `Resumed playback. ${line}` : "Resumed playback.";
      }

      const paused = streamControl?.pauseChannelStream(channelId) ?? true;
      syncController.setPaused(channelId, true);
      const line = attribution?.attribute(channelId, "pause", invoker.userId, nameOf(deps, invoker.userId));
      const announcement = line ? ` ${line}` : "";

      if (!paused) {
        // The pipeline is still resolving or downloading, so there are no
        // producers to pause yet. Remember the intent instead of failing the
        // command: streaming.ts pauses the pipeline as soon as it goes live.
        return `Playback will be paused as soon as the video starts.${announcement}`;
      }

      return `Paused playback.${announcement}`;
    },
  });
};
