/**
 * /vid-skip — Skip the current video and play the next in queue.
 *
 * Announces who skipped ("Übersprungen von X") once.
 *
 * Referenced by: REQ-008
 */
import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import type { SyncController } from "../sync/sync-controller";
import { hostOnlyError } from "./guards";
import type { StreamManager } from "../stream/stream-manager";
import type { AttributionTracker } from "../usecases/attribution";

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

export const registerSkipCommand = (
  ctx: PluginContextLike,
  syncController: SyncController,
  streamManager?: StreamManager,
  attribution?: AttributionTracker,
  userName?: (userId: number) => string
): void => {
  ctx.commands.register({
    name: "vid-skip",
    ephemeral: false,
    description: "Skip the current video",
    executes: async (invoker) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) {
        throw new Error("You must be in a voice channel to skip.");
      }

      const hostError = hostOnlyError(syncController, invoker, channelId);
      if (hostError) return hostError;

      const isPlaying = syncController.isPlaying(channelId);
      const hasActiveStream = streamManager?.isActive(channelId) ?? false;
      if (!isPlaying && !hasActiveStream) {
        return "Nothing is currently playing.";
      }

      await syncController.skip(channelId);
      const line = attribution?.attribute(
        channelId,
        "skip",
        invoker.userId,
        userName?.(invoker.userId) ?? `User ${invoker.userId}`
      );
      return line ? `Skipped. ${line}` : "Skipped.";
    },
  });
};
