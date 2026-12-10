/**
 * /vid-vote <url1> <url2> … opens a poll, /vid-vote <nummer> casts a vote.
 * The poll closes after the configured time and the winner is played.
 */

import type { TCommandArg, TInvokerContext } from "@sharkord/plugin-sdk";
import { formatBallot, type VoteManager } from "../usecases/vote-manager";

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

export type VoteCommandArgs = { input?: string };

export type VoteCommandDeps = {
  voteManager: VoteManager;
  /** Poll length in seconds; the setting is read at open time. */
  getDurationSeconds: () => number;
  /** Clock for the "ends in" line; tests pass the manager's fake clock. */
  now?: () => number;
};

export const registerVoteCommand = (ctx: PluginContextLike, deps: VoteCommandDeps): void => {
  ctx.commands.register<VoteCommandArgs>({
    name: "vid-vote",
    description:
      "Über das nächste Video abstimmen: /vid-vote <url1> <url2> … startet, /vid-vote <nummer> stimmt ab. Der Gewinner startet automatisch.",
    args: [
      {
        name: "input",
        description: "URLs für eine neue Abstimmung, oder die Nummer der Option",
        type: "string",
        required: false,
      },
    ],
    executes: async (invoker, args) => {
      const channelId = invoker.currentVoiceChannelId;
      if (!channelId) throw new Error("Du musst in einem Sprachkanal sein, um abzustimmen.");

      const tokens = String(args.input ?? "")
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean);

      const ballot = deps.voteManager.get(channelId);

      if (tokens.length === 0) {
        return ballot ? formatBallot(ballot) : "Keine Abstimmung. Starte eine mit /vid-vote <url1> <url2> …";
      }

      // One token, all digits: that is a vote on the running poll.
      if (tokens.length === 1 && /^\d+$/.test(tokens[0]!)) {
        const error = deps.voteManager.vote(channelId, invoker.userId, Number(tokens[0]));
        if (error) return error;
        const updated = deps.voteManager.get(channelId);
        return updated ? `Stimme gezählt.\n${formatBallot(updated)}` : "Stimme gezählt.";
      }

      // Otherwise the tokens are the options of a new poll.
      try {
        const opened = deps.voteManager.open(channelId, tokens, deps.getDurationSeconds());
        const now = (deps.now ?? Date.now)();
        const endsIn = Math.max(0, Math.round((opened.closesAt - now) / 1000));
        return `${formatBallot(opened)}\nAbstimmung endet in ${endsIn}s.`;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    },
  });
};
