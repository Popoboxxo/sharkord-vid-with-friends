/**
 * Use case 4: Abstimmung.
 *
 * A poll opens from URLs, users vote by number, it closes after the configured
 * time, and the winner starts. A tie is decided by the option named first -
 * pinned here, so a poll can never run forever.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { VoteManager, formatBallot, formatVoteResult } from "../../src/usecases/vote-manager";
import { registerVoteCommand } from "../../src/commands/vote";
import { createMockPluginContext, type MockPluginContext } from "../integration/mock-plugin-context";

const CHANNEL = 42;
const invoker = (userId: number, channelId: number | null = CHANNEL) => ({
  userId,
  currentVoiceChannelId: channelId ?? undefined,
});

describe("Abstimmung: votes", () => {
  let now: number;
  let votes: VoteManager;

  beforeEach(() => {
    now = 1000;
    votes = new VoteManager(() => now);
  });

  it("opens a poll with numbered options", () => {
    const ballot = votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b", "https://youtu.be/c"], 60);
    expect(ballot.options.map((o) => o.index)).toEqual([1, 2, 3]);
    expect(ballot.closesAt).toBe(now + 60_000);
    expect(formatBallot(ballot)).toContain("1. https://youtu.be/a");
  });

  it("needs at least two different options", () => {
    expect(() => votes.open(CHANNEL, ["https://youtu.be/a"], 60)).toThrow();
    expect(() => votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/a"], 60)).toThrow();
  });

  it("counts one vote per user, a re-vote replaces the old one", () => {
    votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);
    expect(votes.vote(CHANNEL, 1, 1)).toBeNull();
    expect(votes.vote(CHANNEL, 2, 1)).toBeNull();
    expect(votes.vote(CHANNEL, 1, 2)).toBeNull(); // user 1 switches

    const result = votes.result(CHANNEL)!;
    expect(result.tally.map((row) => row.votes)).toEqual([1, 1]);
  });

  it("rejects an invalid option number", () => {
    votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);
    expect(votes.vote(CHANNEL, 1, 3)).toContain("Ungültige");
    expect(votes.vote(CHANNEL, 1, 0)).toContain("Ungültige");
  });

  it("does not close before the configured time", () => {
    votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);
    now += 59_000;
    expect(votes.closeIfDue(CHANNEL)).toBeNull();
    expect(votes.get(CHANNEL)).not.toBeNull();
  });

  it("closes after the configured time and returns the winner", () => {
    votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);
    votes.vote(CHANNEL, 1, 2);
    votes.vote(CHANNEL, 2, 2);

    now += 60_000;
    const result = votes.closeIfDue(CHANNEL)!;
    expect(result.winner.url).toBe("https://youtu.be/b");
    expect(votes.get(CHANNEL)).toBeNull();
    // Closed once only: a second pass cannot start the winner twice.
    expect(votes.closeIfDue(CHANNEL)).toBeNull();
  });

  it("a tie goes to the option named first", () => {
    votes.open(CHANNEL, ["https://youtu.be/first", "https://youtu.be/second"], 60);
    votes.vote(CHANNEL, 1, 2);
    votes.vote(CHANNEL, 2, 1);

    now += 60_000;
    const result = votes.closeIfDue(CHANNEL)!;
    expect(result.tie).toBe(true);
    expect(result.winner.url).toBe("https://youtu.be/first");
    expect(formatVoteResult(result)).toContain("zuerst genannte Option gewinnt");
  });

  it("an empty poll falls back to the first option", () => {
    votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);
    now += 60_000;
    expect(votes.closeIfDue(CHANNEL)!.winner.url).toBe("https://youtu.be/a");
  });

  it("closeDue closes every expired poll in one pass", () => {
    votes.open(1, ["https://youtu.be/a", "https://youtu.be/b"], 60);
    votes.open(2, ["https://youtu.be/c", "https://youtu.be/d"], 60);
    now += 60_000;

    const closed = votes.closeDue();
    expect(closed.length).toBe(2);
    expect(votes.closeDue()).toEqual([]);
  });

  describe("/vid-vote command", () => {
    let ctx: MockPluginContext;
    beforeEach(() => {
      ctx = createMockPluginContext();
      registerVoteCommand(ctx as never, { voteManager: votes, getDurationSeconds: () => 60, now: () => now });
    });

    it("opens a poll from URLs and reports the end time", async () => {
      const reply = await ctx.commands.execute("vid-vote", invoker(1), {
        input: "https://youtu.be/a https://youtu.be/b",
      });
      expect(String(reply)).toContain("Abstimmung endet in 60s");
      expect(votes.get(CHANNEL)?.options.length).toBe(2);
    });

    it("casts a vote by number and echoes the tally", async () => {
      votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);
      const reply = await ctx.commands.execute("vid-vote", invoker(1), { input: "2" });

      expect(String(reply)).toContain("Stimme gezählt");
      expect(votes.result(CHANNEL)?.tally[1]?.votes).toBe(1);
    });

    it("explains that no poll is running", async () => {
      expect(String(await ctx.commands.execute("vid-vote", invoker(1), { input: "1" }))).toContain("Keine Abstimmung");
    });

    it("requires a voice channel", async () => {
      await expect(
        ctx.commands.execute("vid-vote", invoker(1, null), { input: "1 2" })
      ).rejects.toThrow("Sprachkanal");
    });
  });
});
