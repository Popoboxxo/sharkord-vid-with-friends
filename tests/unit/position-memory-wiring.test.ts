/**
 * Position memory wiring: the sync controller reports a checkpoint on pause,
 * stop and end, and starts a video at the offset the resolver returns.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { SyncController } from "../../src/sync/sync-controller";
import { QueueManager } from "../../src/queue/queue-manager";
import { requestPlay } from "../../src/usecases/playback";
import type { QueueItem, ResolvedVideo } from "../../src/queue/types";

const CHANNEL = 5;

const makeItem = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: overrides.id ?? crypto.randomUUID(),
  query: overrides.query ?? "https://youtu.be/test",
  title: overrides.title ?? "Test Video",
  youtubeUrl: overrides.youtubeUrl ?? "https://youtu.be/test",
  streamUrl: overrides.streamUrl ?? "https://stream.example.com/test",
  audioUrl: overrides.audioUrl ?? "https://audio.example.com/test",
  duration: overrides.duration ?? 600,
  thumbnail: overrides.thumbnail ?? "",
  addedBy: overrides.addedBy ?? 1,
  addedAt: overrides.addedAt ?? Date.now(),
});

describe("SyncController: checkpoints", () => {
  let queueManager: QueueManager;
  let starts: Array<{ item: QueueItem; offset?: number }>;
  let syncController: SyncController;
  let checkpoints: Array<{ position: number; reason: string }>;

  beforeEach(() => {
    queueManager = new QueueManager();
    starts = [];
    syncController = new SyncController(queueManager, async (_channelId, item, offset) => {
      starts.push({ item, offset });
    });
    checkpoints = [];
    syncController.onCheckpoint((_channelId, position, reason) => {
      checkpoints.push({ position, reason });
    });
  });

  it("reports the position when playback is paused", () => {
    syncController.setPosition(CHANNEL, 90);
    syncController.setPaused(CHANNEL, true);

    expect(checkpoints).toEqual([{ position: 90, reason: "pause" }]);
  });

  it("does not report a checkpoint when resuming or repeating the pause", () => {
    syncController.setPosition(CHANNEL, 90);
    syncController.setPaused(CHANNEL, true);
    syncController.setPaused(CHANNEL, true);
    syncController.setPaused(CHANNEL, false);

    expect(checkpoints).toHaveLength(1);
  });

  it("reports the position on stop before it is reset", () => {
    queueManager.add(CHANNEL, makeItem());
    syncController.setPosition(CHANNEL, 42);
    syncController.stop(CHANNEL);

    expect(checkpoints).toEqual([{ position: 42, reason: "stop" }]);
    expect(syncController.getPosition(CHANNEL)).toBe(0);
  });

  it("reports the position when the video ends", async () => {
    queueManager.add(CHANNEL, makeItem());
    syncController.setPlaying(CHANNEL, true);
    syncController.setPosition(CHANNEL, 600);

    await syncController.onVideoEnded(CHANNEL);

    expect(checkpoints).toEqual([{ position: 600, reason: "end" }]);
  });

  it("a listener that throws cannot break playback control", () => {
    syncController.onCheckpoint(() => {
      throw new Error("boom");
    });
    syncController.setPosition(CHANNEL, 10);

    expect(() => syncController.setPaused(CHANNEL, true)).not.toThrow();
    expect(syncController.isPaused(CHANNEL)).toBe(true);
  });
});

describe("SyncController: start offset resolver", () => {
  let queueManager: QueueManager;
  let starts: Array<{ item: QueueItem; offset?: number }>;
  let syncController: SyncController;

  beforeEach(() => {
    queueManager = new QueueManager();
    starts = [];
    syncController = new SyncController(queueManager, async (_channelId, item, offset) => {
      starts.push({ item, offset });
    });
  });

  it("starts play() at the resolved position", async () => {
    queueManager.add(CHANNEL, makeItem({ query: "https://youtu.be/abc" }));
    syncController.setStartOffsetResolver((_channelId, item) =>
      item.query === "https://youtu.be/abc" ? 754 : 0
    );

    await syncController.play(CHANNEL);

    expect(starts[0]?.offset).toBe(754);
    expect(syncController.getPosition(CHANNEL)).toBe(754);
  });

  it("starts skip() at the resolved position of the next video", async () => {
    queueManager.add(CHANNEL, makeItem({ query: "https://youtu.be/first" }));
    queueManager.add(CHANNEL, makeItem({ query: "https://youtu.be/second" }));
    syncController.setStartOffsetResolver((_channelId, item) =>
      item.query === "https://youtu.be/second" ? 300 : 0
    );

    await syncController.skip(CHANNEL);

    expect(starts[0]?.item.query).toBe("https://youtu.be/second");
    expect(starts[0]?.offset).toBe(300);
  });

  it("keeps offset 0 when the resolver returns 0 or garbage", async () => {
    queueManager.add(CHANNEL, makeItem());
    syncController.setStartOffsetResolver(() => Number.NaN);

    await syncController.play(CHANNEL);

    expect(starts[0]?.offset).toBeUndefined();
    expect(syncController.getPosition(CHANNEL)).toBe(0);
  });
});

describe("requestPlay: the shared play path", () => {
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

  it("resolves, queues and starts a video at its saved position", async () => {
    const queueManager = new QueueManager();
    const starts: Array<{ query: string; offset?: number }> = [];
    const syncController = new SyncController(queueManager, async (_channelId, item, offset) => {
      starts.push({ query: item.query, offset });
    });
    syncController.setStartOffsetResolver((_channelId, item) =>
      item.query === "https://youtu.be/abc" ? 754 : 0
    );

    const result = await requestPlay(
      {
        queueManager,
        syncController,
        resolve: async (sourceUrl: string) => resolved(sourceUrl),
        loggers: { log: () => {}, debug: () => {}, error: () => {} },
      },
      CHANNEL,
      1,
      "https://youtu.be/abc"
    );

    expect(result.item?.query).toBe("https://youtu.be/abc");
    expect(result.started).toBe(true);
    expect(result.startAt).toBe(754);
    expect(starts).toEqual([{ query: "https://youtu.be/abc", offset: 754 }]);
  });

  it("only queues when something already runs", async () => {
    const queueManager = new QueueManager();
    const starts: string[] = [];
    const syncController = new SyncController(queueManager, async (_channelId, item) => {
      starts.push(item.query);
    });
    queueManager.add(CHANNEL, makeItem({ query: "https://youtu.be/running" }));
    syncController.setPlaying(CHANNEL, true);

    const result = await requestPlay(
      {
        queueManager,
        syncController,
        resolve: async (sourceUrl: string) => resolved(sourceUrl),
        loggers: { log: () => {}, debug: () => {}, error: () => {} },
      },
      CHANNEL,
      1,
      "https://youtu.be/next"
    );

    expect(result.started).toBe(false);
    expect(result.startAt).toBe(0);
    expect(starts).toEqual([]);
    expect(queueManager.getState(CHANNEL).upcoming.map((item) => item.query)).toEqual([
      "https://youtu.be/next",
    ]);
  });
});
