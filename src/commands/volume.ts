/**
 * /volume <0-100> — Set the playback volume.
 *
 * Referenced by: REQ-012
 */
import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import type { SyncController } from "../sync/sync-controller";
import { hostOnlyError } from "./guards";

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

export const registerVolumeCommand = (
  ctx: PluginContextLike,
  syncController: SyncController
): void => {
  ctx.commands.register<{ level: number }>({
    name: "vid-volume",
    description: "Set the playback volume (0-100)",
    args: [
      {
        name: "level",
        description: "Volume level from 0 to 100",
        type: "number",
        required: true,
      },
    ],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) {
        throw new Error("You must be in a voice channel to set volume.");
      }

      const hostError = hostOnlyError(syncController, invoker, channelId);
      if (hostError) return hostError;

      if (args.level < 0 || args.level > 100) {
        throw new Error("Volume must be between 0 and 100.");
      }

      syncController.setVolume(channelId, args.level);
      if (syncController.applyVolumeLive(channelId)) {
        return `Volume set to ${args.level}%. Applied to the running video.`;
      }
      return `Volume set to ${args.level}%. Applies to the next video.`;
    },
  });
};

