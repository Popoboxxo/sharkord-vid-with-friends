/**
 * Voting for the next video: `/vid-vote <url1> <url2> <url3>` opens a poll,
 * `/vid-vote <nummer>` casts a vote, and when the poll closes the winner is
 * played through the same path as an explicit play.
 *
 * Tie-break is deterministic and pinned by a test: the option named first wins,
 * so a poll always ends and never hangs on a draw.
 */

export type VoteOption = {
  /** 1-based number users type. */
  index: number;
  url: string;
};

export type VoteBallot = {
  options: VoteOption[];
  /** userId -> option index; one vote per user, re-voting replaces it. */
  votes: Map<number, number>;
  openedAt: number;
  closesAt: number;
};

export type VoteResult = {
  winner: VoteOption;
  tally: Array<{ option: VoteOption; votes: number }>;
  tie: boolean;
};

export class VoteManager {
  private readonly ballots = new Map<number, VoteBallot>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  get(channelId: number): VoteBallot | null {
    return this.ballots.get(channelId) ?? null;
  }

  /** Open a poll; a running one is replaced. Needs at least two options. */
  open(channelId: number, urls: string[], durationSeconds: number): VoteBallot {
    const unique = [...new Set(urls.map((url) => url.trim()).filter(Boolean))];
    if (unique.length < 2) throw new Error("A vote needs at least two different videos.");
    if (unique.length > 5) throw new Error("A vote takes at most five videos.");

    const openedAt = this.now();
    const ballot: VoteBallot = {
      options: unique.map((url, i) => ({ index: i + 1, url })),
      votes: new Map(),
      openedAt,
      closesAt: openedAt + Math.max(5, Math.floor(durationSeconds)) * 1000,
    };
    this.ballots.set(channelId, ballot);
    return ballot;
  }

  /** Cast (or change) a vote. Returns an error string instead of throwing. */
  vote(channelId: number, userId: number, option: number): string | null {
    const ballot = this.ballots.get(channelId);
    if (!ballot) return "Keine Abstimmung läuft. Starte eine mit /vid-vote <url1> <url2> …";
    if (!Number.isInteger(option) || option < 1 || option > ballot.options.length) {
      return `Ungültige Stimme: wähle 1-${ballot.options.length}.`;
    }
    ballot.votes.set(userId, option);
    return null;
  }

  /** Whether the poll's time is up (or it was closed early). */
  isClosed(channelId: number): boolean {
    const ballot = this.ballots.get(channelId);
    return !ballot || this.now() >= ballot.closesAt;
  }

  /**
   * Tally and pick the winner.
   *
   * TIE RULE: when two or more options share the highest count, the option
   * that appears first in ballot order wins (lowest index, i.e. the one named
   * first in the command). The rule is "earliest in ballot order", not "the
   * entry that reached the count first" - votes are a Map and carry no order,
   * so ballot order is the only deterministic, explainable tie-break.
   */
  result(channelId: number): VoteResult | null {
    const ballot = this.ballots.get(channelId);
    if (!ballot) return null;

    const counts = new Map<number, number>();
    for (const option of ballot.options) counts.set(option.index, 0);
    for (const option of ballot.votes.values()) {
      counts.set(option, (counts.get(option) ?? 0) + 1);
    }

    const tally = ballot.options.map((option) => ({ option, votes: counts.get(option.index) ?? 0 }));
    let winner = tally[0]!;
    let tie = false;
    let max = -1;
    for (const row of tally) {
      if (row.votes > max) {
        max = row.votes;
        winner = row;
        tie = false;
      } else if (row.votes === max) {
        tie = true;
      }
    }
    return { winner: winner.option, tally, tie };
  }

  /**
   * Close the poll once and return its result, or null while it is still open.
   * The ballot is removed first, so a second call cannot start the winner twice.
   */
  closeIfDue(channelId: number): VoteResult | null {
    const ballot = this.ballots.get(channelId);
    if (!ballot || this.now() < ballot.closesAt) return null;
    const result = this.result(channelId);
    this.ballots.delete(channelId);
    return result;
  }

  /** Every poll whose time is up, closed in one pass (runner entry point). */
  closeDue(): Array<{ channelId: number; result: VoteResult }> {
    const closed: Array<{ channelId: number; result: VoteResult }> = [];
    for (const channelId of [...this.ballots.keys()]) {
      const result = this.closeIfDue(channelId);
      if (result) closed.push({ channelId, result });
    }
    return closed;
  }

  /** Close a poll early (cancel). */
  cancel(channelId: number): boolean {
    return this.ballots.delete(channelId);
  }
}

/** `1. https://… (3 Stimmen)` lines for the poll message. */
export const formatBallot = (ballot: VoteBallot): string => {
  const counts = new Map<number, number>();
  for (const option of ballot.votes.values()) counts.set(option, (counts.get(option) ?? 0) + 1);
  const lines = ballot.options.map(
    (option) => `${option.index}. ${option.url} (${counts.get(option.index) ?? 0})`
  );
  return [
    "Abstimmung: welches Video soll laufen? Stimme mit /vid-vote <nummer> ab.",
    ...lines,
  ].join("\n");
};

/** `Gewinner: <url> (mit X Stimmen)` after a closed poll. */
export const formatVoteResult = (result: VoteResult): string => {
  const votes = result.tally.find((row) => row.option.index === result.winner.index)?.votes ?? 0;
  const head = result.tie
    ? `Gleichstand — die zuerst genannte Option gewinnt: ${result.winner.url}`
    : `Gewinner: ${result.winner.url}`;
  return `${head} (${votes} Stimme${votes === 1 ? "" : "n"})`;
};

/** Whether nobody voted at all (all options at 0). */
export const hasNoVotes = (result: VoteResult): boolean =>
  result.tally.every((row) => row.votes === 0);

/** The honest line when a poll ends without a single vote: nothing starts. */
export const formatNoVotes = (): string =>
  "Die Abstimmung ist beendet, aber niemand hat abgestimmt — es wird nichts gestartet.";
