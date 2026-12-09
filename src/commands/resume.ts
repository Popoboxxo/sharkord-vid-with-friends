/**
 * /resume — Resume a paused stream.
 *
 * Referenced by: REQ-034
 */
import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import type { SyncController } from "../sync/sync-controller";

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
      executes: (invoker: TInvokerContext, args: TArgs) => Promise<unknown>;
    }) => void;
  };
};

export const registerResumeCommand = (
  ctx: PluginContextLike,
  syncController: SyncController,
  streamControl?: StreamControlLike
): void => {
  ctx.commands.register({
    name: "vid-resume",
    description: "Resume a paused video",
    executes: async (invoker) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) {
        throw new Error("You must be in a voice channel to resume.");
      }

      const isPlaying = syncController.isPlaying(channelId);
      const hasActiveStream = streamControl?.isActive?.(channelId) ?? false;
      if (!isPlaying && !hasActiveStream) {
        return "Nothing is currently playing.";
      }

      if (!syncController.isPaused(channelId)) {
        return "No paused video to resume.";
      }

      const resumed = streamControl?.resumeChannelStream(channelId) ?? true;
      if (!resumed) {
        // The pause was only remembered while the video was loading, so there
        // is nothing to resume yet. Clearing the flag is the whole job.
        syncController.setPaused(channelId, false);
        return "Playback will start normally when the video is ready.";
      }

      syncController.setPaused(channelId, false);
      return "Resumed playback.";
    },
  });
};

