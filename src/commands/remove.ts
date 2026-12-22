/**
 * /remove <position> — Remove a video from the queue by position.
 *
 * Referenced by: REQ-007
 */
import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import type { QueueManager } from "../queue/queue-manager";
import type { SyncController } from "../sync/sync-controller";
import { hostOnlyError } from "./guards";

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

export const registerRemoveCommand = (
  ctx: PluginContextLike,
  queueManager: QueueManager,
  syncController?: SyncController
): void => {
  ctx.commands.register<{ position: number }>({
    name: "vid-remove",
    ephemeral: false,
    description: "Remove a video from the queue by position",
    args: [
      {
        name: "position",
        description: "Position in the queue (use /queue to see positions)",
        type: "number",
        required: true,
      },
    ],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) {
        throw new Error("You must be in a voice channel to remove videos.");
      }

      if (syncController) {
        const hostError = hostOnlyError(syncController, invoker, channelId);
        if (hostError) return hostError;
        // Removing the item that is playing right now must stop it, not leave
        // the stream running with a queue entry that no longer exists.
        if (args.position === 1 && syncController.isPlaying(channelId)) {
          await syncController.skip(channelId);
          return "Removed the current video and moved on.";
        }
      }

      const removed = queueManager.remove(channelId, args.position);
      if (!removed) {
        return "Invalid position. Use /vid-queue to see the current queue.";
      }

      return `Removed: ${removed.title}`;
    },
  });
};

