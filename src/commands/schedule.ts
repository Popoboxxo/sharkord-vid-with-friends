/**
 * /vid-schedule <HH:MM> [video-url...] — plan a film night.
 *
 * Fills the queue ahead of time and starts playback at the given server-local
 * time. Works without a running stream and survives a server restart (the
 * schedule lives in the plugin storage). `cancel` / `show` manage it.
 */

import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import {
  formatClock,
  nextOccurrence,
  parseClockTime,
  type ScheduleManager,
  type ScheduledSession,
} from "../usecases/schedule-manager";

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

export type ScheduleCommandArgs = { time: string; videos?: string };

export const registerScheduleCommand = (
  ctx: PluginContextLike,
  scheduleManager: ScheduleManager,
  now: () => number = Date.now
): void => {
  ctx.commands.register<ScheduleCommandArgs>({
    name: "vid-schedule",
    ephemeral: false,
    description:
      "Filmabend planen: /vid-schedule <HH:MM> [video-url...] füllt die Queue vorab und startet zur Uhrzeit. 'cancel' oder 'show' verwalten den Plan.",
    args: [
      {
        name: "time",
        description: "Startzeit als HH:MM (Serverzeit), oder 'cancel' / 'show'",
        type: "string",
        required: true,
      },
      {
        name: "videos",
        description: "Optionale Video-URLs, durch Leerzeichen getrennt (leer = vorhandene Queue starten)",
        type: "string",
        required: false,
      },
    ],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) throw new Error("Du musst in einem Sprachkanal sein, um einen Filmabend zu planen.");

      const raw = String(args.time ?? "").trim();

      if (raw.toLowerCase() === "cancel") {
        const had = await scheduleManager.cancel(channelId);
        return had ? "Filmabend abgesagt." : "Es ist kein Filmabend geplant.";
      }

      if (raw.toLowerCase() === "show") {
        const session = scheduleManager.get(channelId);
        if (!session) return "Es ist kein Filmabend geplant.";
        const list = session.urls.length > 0 ? ` (${session.urls.length} Videos)` : " (vorhandene Queue)";
        return `Filmabend um ${formatClock(session.startAt)}${list}.`;
      }

      const clock = parseClockTime(raw);
      if (!clock) return "Ungültige Uhrzeit. Erwartet HH:MM, z. B. /vid-schedule 20:30 <url>.";

      const urls = String(args.videos ?? "")
        .split(/\s+/)
        .map((part) => part.trim())
        .filter(Boolean);

      const startAt = nextOccurrence(now(), clock.hours, clock.minutes);
      const session: ScheduledSession = {
        channelId,
        startAt,
        urls,
        createdBy: invoker.userId,
        createdAt: now(),
      };
      await scheduleManager.schedule(session);

      const when = formatClock(startAt);
      return urls.length > 0
        ? `Filmabend um ${when} geplant: ${urls.length} Video${urls.length === 1 ? "" : "s"} in der Queue.`
        : `Filmabend um ${when} geplant: die vorhandene Queue startet dann.`;
    },
  });
};
