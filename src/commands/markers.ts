/**
 * /vid-mark [name], /vid-marks, /vid-jump <n> — markers in the running video.
 *
 * A jump goes through the existing seek path (SyncController.seek), so it moves
 * the shared stream for everyone in the voice channel.
 */

import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import type { SyncController } from "../sync/sync-controller";
import type { Marker, MarkerStore } from "../usecases/markers";
import { formatDurationClock } from "../utils/time-format";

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

const markerLine = (marker: Marker): string =>
  `${marker.index}. ${marker.name} @ ${formatDurationClock(marker.position)}`;

export const registerMarkerCommands = (
  ctx: PluginContextLike,
  markerStore: MarkerStore,
  syncController: SyncController
): void => {
  ctx.commands.register<{ name?: string }>({
    name: "vid-mark",
    ephemeral: false,
    description: "Setzt an der aktuellen Position einen Marker mit Namen",
    args: [{ name: "name", description: "Name des Markers, z. B. 'ab hier nochmal'", type: "string", required: false }],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) throw new Error("Du musst in einem Sprachkanal sein, um einen Marker zu setzen.");
      if (!syncController.isPlaying(channelId)) return "Es läuft gerade kein Video.";

      const position = syncController.getPosition(channelId);
      const marker = markerStore.add(channelId, String(args?.name ?? ""), position, invoker.userId);
      return `Marker ${marker.index} gesetzt: ${marker.name} @ ${formatDurationClock(marker.position)}.`;
    },
  });

  ctx.commands.register({
    name: "vid-marks",
    ephemeral: false,
    description: "Listet alle Marker im aktuellen Video",
    executes: async (invoker) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) throw new Error("Du musst in einem Sprachkanal sein.");

      const markers = markerStore.list(channelId);
      if (markers.length === 0) return "Noch keine Marker. Setze einen mit /vid-mark <name>.";
      return ["Marker:", ...markers.map(markerLine)].join("\n");
    },
  });

  ctx.commands.register<{ index: number }>({
    name: "vid-jump",
    ephemeral: false,
    description: "Springt zu einem Marker (für alle im Kanal)",
    args: [{ name: "index", description: "Nummer des Markers aus /vid-marks", type: "number", required: true }],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) throw new Error("Du musst in einem Sprachkanal sein.");

      const marker = markerStore.get(channelId, Number(args?.index));
      if (!marker) return `Kein Marker ${args?.index}. /vid-marks zeigt alle.`;

      const result = syncController.seek(channelId, marker.position);
      if (!result.ok) return "Springen geht gerade nicht: kein laufendes Video oder Seek nicht unterstützt.";
      return `Springe zu ${marker.name} (${formatDurationClock(marker.position)}).`;
    },
  });
};
