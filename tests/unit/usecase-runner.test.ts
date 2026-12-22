/**
 * The co-watching runner: due schedules start the film night, expired votes
 * start the winner - exactly once, and with a fake playback so no pipeline is
 * involved.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { CoWatching } from "../../src/usecases/co-watching";
import { MemoryStorage } from "../../src/usecases/storage";
import { QueueManager } from "../../src/queue/queue-manager";
import { SyncController } from "../../src/sync/sync-controller";
import type { QueueItem, ResolvedVideo } from "../../src/queue/types";

const CHANNEL = 7;
const USER = 3;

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

describe("Co-watching runner", () => {
  let now: number;
  let storage: MemoryStorage;
  let queueManager: QueueManager;
  let syncController: SyncController;
  let started: string[];
  let announced: string[];
  let cowatch: CoWatching;

  beforeEach(() => {
    now = 1_000_000;
    storage = new MemoryStorage();
    queueManager = new QueueManager();
    started = [];
    announced = [];
    syncController = new SyncController(queueManager, async (_channelId, item: QueueItem) => {
      started.push(item.query);
    });
    cowatch = new CoWatching(
      storage,
      {
        queueManager,
        syncController,
        resolve: async (sourceUrl: string) => resolved(sourceUrl),
        loggers: { log: () => {}, debug: () => {}, error: () => {} },
      },
      {
        now: () => now,
        announce: (_channelId, text) => {
          announced.push(text);
        },
      }
    );
  });

  it("starts a due film night exactly once", async () => {
    await cowatch.schedule.schedule({
      channelId: CHANNEL,
      startAt: now + 10_000,
      urls: ["https://youtu.be/a", "https://youtu.be/b"],
      createdBy: USER,
      createdAt: now,
    });

    await cowatch.tick();
    expect(started).toEqual([]);

    now += 11_000;
    await cowatch.tick();

    // Both URLs are queued, the first one started; the host is the planner.
    expect(queueManager.getState(CHANNEL).size).toBe(2);
    expect(started).toEqual(["https://youtu.be/a"]);
    expect(syncController.getHostUserId(CHANNEL)).toBe(USER);

    // No replay on the next pass.
    await cowatch.tick();
    expect(started.length).toBe(1);
  });

  it("keeps the film night for a retry when the start fails", async () => {
    // Nothing can start: the start function throws (no voice runtime yet).
    syncController = new SyncController(queueManager, async () => {
      throw new Error("no voice runtime");
    });
    cowatch = new CoWatching(
      storage,
      {
        queueManager,
        syncController,
        resolve: async (sourceUrl: string) => resolved(sourceUrl),
        loggers: { log: () => {}, debug: () => {}, error: () => {} },
      },
      { now: () => now }
    );

    await cowatch.schedule.schedule({
      channelId: CHANNEL,
      startAt: now,
      urls: ["https://youtu.be/a"],
      createdBy: USER,
      createdAt: now,
    });

    await cowatch.tick();

    const kept = cowatch.schedule.get(CHANNEL);
    expect(kept).not.toBeNull();
    expect(kept?.attempts).toBe(1);
    expect(kept?.startAt).toBe(now + 60_000);
  });

  it("gives up after the retry limit", async () => {
    syncController = new SyncController(queueManager, async () => {
      throw new Error("no voice runtime");
    });
    cowatch = new CoWatching(
      storage,
      {
        queueManager,
        syncController,
        resolve: async (sourceUrl: string) => resolved(sourceUrl),
        loggers: { log: () => {}, debug: () => {}, error: () => {} },
      },
      { now: () => now }
    );

    await cowatch.schedule.schedule({
      channelId: CHANNEL,
      startAt: now,
      urls: ["https://youtu.be/a"],
      createdBy: USER,
      createdAt: now,
      attempts: 5,
    });

    await cowatch.tick();
    expect(cowatch.schedule.get(CHANNEL)).toBeNull();
  });

  it("closes an expired vote and starts the winner", async () => {
    const ballot = cowatch.votes.open(CHANNEL, ["https://youtu.be/first", "https://youtu.be/second"], 60);
    cowatch.votes.vote(CHANNEL, 1, 2);
    cowatch.votes.vote(CHANNEL, 2, 2);

    await cowatch.tick();
    expect(cowatch.votes.get(CHANNEL)).not.toBeNull();

    now = ballot.closesAt + 1;
    await cowatch.tick();

    expect(cowatch.votes.get(CHANNEL)).toBeNull();
    expect(started).toEqual(["https://youtu.be/second"]);
    expect(announced.some((line) => line.includes("Gewinner"))).toBe(true);
  });

  it("a tied vote starts the option named first", async () => {
    const ballot = cowatch.votes.open(CHANNEL, ["https://youtu.be/first", "https://youtu.be/second"], 60);
    cowatch.votes.vote(CHANNEL, 1, 2);
    cowatch.votes.vote(CHANNEL, 2, 1);

    now = ballot.closesAt + 1;
    await cowatch.tick();

    expect(started).toEqual(["https://youtu.be/first"]);
    expect(announced.some((line) => line.includes("zuerst genannte Option gewinnt"))).toBe(true);
  });

  it("a vote does not interrupt a running video, it only queues the winner", async () => {
    queueManager.add(CHANNEL, {
      id: "running",
      query: "https://youtu.be/running",
      title: "Running",
      youtubeUrl: "https://youtu.be/running",
      streamUrl: "s",
      audioUrl: "a",
      duration: 600,
      thumbnail: "",
      addedBy: USER,
      addedAt: now,
    });
    syncController.setPlaying(CHANNEL, true);

    const ballot = cowatch.votes.open(CHANNEL, ["https://youtu.be/first", "https://youtu.be/second"], 60);
    cowatch.votes.vote(CHANNEL, 1, 2);
    now = ballot.closesAt + 1;
    await cowatch.tick();

    // Nothing restarted; the running item stays, the winner is queued behind it.
    expect(started).toEqual([]);
    expect(queueManager.getCurrent(CHANNEL)?.query).toBe("https://youtu.be/running");
    expect(queueManager.getState(CHANNEL).upcoming.map((item) => item.query)).toEqual([
      "https://youtu.be/second",
    ]);
  });
});
