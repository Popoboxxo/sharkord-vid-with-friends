/**
 * /vid-talk [seconds] — Plauderpause: pause for X seconds, then resume by
 * itself so nobody has to remember to press resume.
 *
 * The pause goes through the same stream/sync calls as /vid-pause; a running
 * talk timer is cancelled by a manual resume, a skip or a stop.
 */

import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import type { SyncController } from "../sync/sync-controller";
import { DEFAULT_TALK_SECONDS, type TalkTimer } from "../usecases/talk-timer";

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

export type TalkCommandDeps = {
  syncController: SyncController;
  streamControl?: StreamControlLike;
  talkTimer: TalkTimer;
  /** Default length when the command gets no argument; from the setting. */
  getDefaultSeconds: () => number;
};

export const registerTalkCommand = (ctx: PluginContextLike, deps: TalkCommandDeps): void => {
  const { syncController, streamControl, talkTimer } = deps;

  ctx.commands.register<{ seconds: number }>({
    name: "vid-talk",
    ephemeral: false,
    description:
      "Plauderpause: pausiert das Video für X Sekunden und setzt danach automatisch fort",
    args: [
      {
        name: "seconds",
        description: `Pause in Sekunden (Standard ${DEFAULT_TALK_SECONDS})`,
        type: "number",
        required: false,
      },
    ],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) throw new Error("Du musst in einem Sprachkanal sein, um eine Plauderpause zu starten.");

      const isPlaying = syncController.isPlaying(channelId);
      const hasActiveStream = streamControl?.isActive?.(channelId) ?? false;
      if (!isPlaying && !hasActiveStream) return "Es läuft gerade kein Video.";

      // A second /vid-talk replaces the first one instead of stacking.
      const requested = Number(args?.seconds);
      const seconds = Number.isFinite(requested) && requested > 0 ? requested : deps.getDefaultSeconds();

      const paused = streamControl?.pauseChannelStream(channelId) ?? true;
      syncController.setPaused(channelId, true);

      talkTimer.start(channelId, seconds, (id) => {
        const resumed = streamControl?.resumeChannelStream(id) ?? true;
        syncController.setPaused(id, false);
        if (!resumed) {
          // Nothing to resume (stream already gone): keep the state honest.
          return;
        }
      });

      return paused
        ? `Plauderpause: ${Math.floor(seconds)}s, dann geht es automatisch weiter.`
        : `Plauderpause: ${Math.floor(seconds)}s, die Wiedergabe pausiert, sobald das Video bereit ist.`;
    },
  });
};
