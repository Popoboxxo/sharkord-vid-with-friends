/**
 * Vote winner: when a ballot expires the winner starts through the same path
 * as an explicit play (requestPlay), a tie goes to the first option, a ballot
 * without votes starts nothing, and a cancelled ballot starts nothing.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { CoWatching } from "../../src/usecases/co-watching";
import { MemoryStorage } from "../../src/usecases/storage";
import { QueueManager } from "../../src/queue/queue-manager";
import { SyncController } from "../../src/sync/sync-controller";
import { formatNoVotes } from "../../src/usecases/vote-manager";
import { registerVoteCommand } from "../../src/commands/vote";
import { createMockPluginContext } from "../integration/mock-plugin-context";
import type { ResolvedVideo } from "../../src/queue/types";

const CHANNEL = 9;
const USER = 2;

const resolved = (source: string): ResolvedVideo => ({
  title: `Video ${source}`,
  youtubeUrl: source,
  streamUrl: `${source}#stream`,
  audioUrl: `${source}#audio`,
  duration: 600,
  thumbnail: "",
  videoFormatId: "137",
  audioFormatId: "251",
});

describe("Vote winner", () => {
  let now: number;
  let queueManager: QueueManager;
  let syncController: SyncController;
  /** Every call of the shared play path, in order. */
  let playCalls: Array<{ query: string; offset?: number }>;
  let announced: string[];
  let cowatch: CoWatching;

  beforeEach(() => {
    now = 1_000_000;
    queueManager = new QueueManager();
    playCalls = [];
    announced = [];
    syncController = new SyncController(queueManager, async (_channelId, item, offset) => {
      playCalls.push({ query: item.query, offset });
    });
    cowatch = new CoWatching(
      new MemoryStorage(),
      {
        queueManager,
        syncController,
        resolve: async (sourceUrl: string) => resolved(sourceUrl),
        loggers: { log: () => {}, debug: () => {}, error: () => {} },
      },
      { now: () => now, announce: (_channelId, text) => { announced.push(text); } }
    );
  });

  it("starts the winner through the shared play path and names it with its count", async () => {
    const ballot = cowatch.votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);
    cowatch.votes.vote(CHANNEL, 1, 2);
    cowatch.votes.vote(CHANNEL, 2, 2);
    cowatch.votes.vote(CHANNEL, 3, 1);

    now = ballot.closesAt;
    await cowatch.tick();

    // The same start path as an explicit play: the queue's play(), not a copy of it.
    expect(playCalls.map((call) => call.query)).toEqual(["https://youtu.be/b"]);
    expect(queueManager.getCurrent(CHANNEL)?.query).toBe("https://youtu.be/b");
    expect(announced).toContain("Gewinner: https://youtu.be/b (2 Stimmen)");
  });

  it("a tie goes to the option named first in ballot order", async () => {
    const ballot = cowatch.votes.open(CHANNEL, ["https://youtu.be/second-named", "https://youtu.be/first-named"], 60);
    // "second-named" gets one vote, "first-named" gets one vote: both 1.
    cowatch.votes.vote(CHANNEL, 1, 1);
    cowatch.votes.vote(CHANNEL, 2, 2);

    now = ballot.closesAt;
    await cowatch.tick();

    // Ballot order = command order: option 1 is "second-named", so it wins.
    expect(playCalls.map((call) => call.query)).toEqual(["https://youtu.be/second-named"]);
    expect(announced.some((line) => line.includes("Gleichstand"))).toBe(true);
  });

  it("tie between 3 options: the earliest option with the top count wins", async () => {
    const ballot = cowatch.votes.open(
      CHANNEL,
      ["https://youtu.be/a", "https://youtu.be/b", "https://youtu.be/c"],
      60
    );
    cowatch.votes.vote(CHANNEL, 1, 2);
    cowatch.votes.vote(CHANNEL, 2, 3);

    now = ballot.closesAt;
    await cowatch.tick();

    expect(playCalls.map((call) => call.query)).toEqual(["https://youtu.be/b"]);
  });

  it("posts one honest message and starts nothing when nobody voted", async () => {
    const ballot = cowatch.votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);

    now = ballot.closesAt;
    await cowatch.tick();

    expect(playCalls).toEqual([]);
    expect(queueManager.getState(CHANNEL).size).toBe(0);
    expect(announced).toEqual([formatNoVotes()]);
  });

  it("a ballot cancelled before the deadline starts nothing", async () => {
    cowatch.votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);
    cowatch.votes.vote(CHANNEL, 1, 1);
    expect(cowatch.votes.cancel(CHANNEL)).toBe(true);

    now += 120_000;
    await cowatch.tick();

    expect(playCalls).toEqual([]);
    expect(announced).toEqual([]);
  });

  it("/vid-vote cancel closes the ballot", async () => {
    const ctx = createMockPluginContext();
    registerVoteCommand(ctx as never, {
      voteManager: cowatch.votes,
      getDurationSeconds: () => 60,
      now: () => now,
    });
    cowatch.votes.open(CHANNEL, ["https://youtu.be/a", "https://youtu.be/b"], 60);

    const reply = String(
      await ctx.commands.execute("vid-vote", { userId: USER, currentVoiceChannelId: CHANNEL }, { input: "cancel" })
    );

    expect(reply).toContain("abgebrochen");
    expect(cowatch.votes.get(CHANNEL)).toBeNull();
  });
});
