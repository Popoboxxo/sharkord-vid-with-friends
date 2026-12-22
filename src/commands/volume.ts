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
      ephemeral?: boolean;
      executes: (invoker: TInvokerContext, args: TArgs) => Promise<unknown>;
    }) => void;
  };
};

export const registerVolumeCommand = (
  ctx: PluginContextLike,
  syncController: SyncController
): void => {
  ctx.commands.register<{ level?: number | string }>({
    name: "vid-volume",
    ephemeral: false,
    description: "Set the playback volume (0-100), or show it when no level is given",
    args: [
      {
        name: "level",
        description: "Volume level from 0 to 100 (omit to show the current level)",
        type: "number",
        required: false,
      },
    ],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) {
        throw new Error("You must be in a voice channel to set volume.");
      }

      // Ohne Argument zeigt der Befehl den aktuellen Pegel, statt den Host
      // mit einer Zod-Meldung ("expected number, received nan") antworten zu
      // lassen - der haeufigste Fall ist "wie laut steht es gerade?".
      const hostError = hostOnlyError(syncController, invoker, channelId);
      if (hostError) return hostError;

      const raw = args?.level;
      const parsed = typeof raw === "string" ? Number(raw.replace("%", "").trim()) : raw;
      if (parsed === undefined || parsed === null || Number.isNaN(parsed)) {
        const current = syncController.getVolume(channelId);
        return `Volume is ${current}%. Use /vid-volume <0-100> to change it.`;
      }

      if (parsed < 0 || parsed > 100) {
        throw new Error("Volume must be between 0 and 100.");
      }

      const level = Math.round(parsed);
      syncController.setVolume(channelId, level);
      if (syncController.applyVolumeLive(channelId)) {
        return `Volume set to ${level}%. Applied to the running video.`;
      }
      return `Volume set to ${level}%. Applies to the next video.`;
    },
  });
};
