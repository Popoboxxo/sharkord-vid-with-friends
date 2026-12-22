/**
 * Use case 6: Plauderpause.
 *
 * /vid-talk pauses for X seconds and resumes by itself - one pause that ends
 * itself, so nobody has to remember the resume. The timers are deterministic
 * (FakeScheduler), so the tests never sleep.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { DEFAULT_TALK_SECONDS, FakeScheduler, TalkTimer } from "../../src/usecases/talk-timer";
import { registerTalkCommand } from "../../src/commands/talk";
import { QueueManager } from "../../src/queue/queue-manager";
import { SyncController } from "../../src/sync/sync-controller";
import { createMockPluginContext, type MockPluginContext } from "../integration/mock-plugin-context";
import type { QueueItem } from "../../src/queue/types";

const CHANNEL = 42;
const invoker = (channelId: number | null = CHANNEL) => ({
  userId: 7,
  currentVoiceChannelId: channelId ?? undefined,
});

const makeItem = (): QueueItem => ({
  id: crypto.randomUUID(),
  query: "test",
  title: "Test Video",
  youtubeUrl: "https://youtu.be/test",
  streamUrl: "https://example.com/stream",
  audioUrl: "https://example.com/audio",
  duration: 600,
  thumbnail: "",
  addedBy: 1,
  addedAt: Date.now(),
});

describe("Plauderpause: talk timer", () => {
  it("fires the resume callback once after the time", () => {
    const scheduler = new FakeScheduler();
    const timer = new TalkTimer(scheduler);
    const ended: number[] = [];

    timer.start(1, 30, (channelId) => {
      ended.push(channelId);
    });

    expect(ended).toEqual([]);
    scheduler.fire();
    expect(ended).toEqual([1]);
    expect(timer.get(1)).toBeNull();
  });

  it("a new talk pause replaces the old one instead of stacking", () => {
    const scheduler = new FakeScheduler();
    const timer = new TalkTimer(scheduler);
    const ended: number[] = [];

    timer.start(1, 30, (id) => {
      ended.push(id);
    });
    timer.start(1, 60, (id) => {
      ended.push(id);
    });

    // Only the second timer is armed; the first was cancelled.
    expect(scheduler.size).toBe(1);
    scheduler.fire();
    expect(ended).toEqual([1]);
  });

  it("cancel stops a pending resume", () => {
    const scheduler = new FakeScheduler();
    const timer = new TalkTimer(scheduler);
    const ended: number[] = [];
    timer.start(1, 30, (id) => {
      ended.push(id);
    });
    expect(timer.cancel(1)).toBe(true);

    scheduler.fire();
    expect(ended).toEqual([]);
  });

  it("clamps the length", () => {
    const scheduler = new FakeScheduler();
    const timer = new TalkTimer(scheduler);
    expect(timer.start(1, 0, () => {}).seconds).toBe(1);
    expect(timer.start(2, 99_999, () => {}).seconds).toBe(3600);
    timer.cancelAll();
    expect(scheduler.size).toBe(0);
  });

  describe("/vid-talk command", () => {
    let ctx: MockPluginContext;
    let syncController: SyncController;
    let scheduler: FakeScheduler;
    let timer: TalkTimer;
    let paused: number[];
    let resumed: number[];

    beforeEach(() => {
      ctx = createMockPluginContext();
      const queueManager = new QueueManager();
      queueManager.add(CHANNEL, makeItem());
      syncController = new SyncController(queueManager, async () => {});
      syncController.setPlaying(CHANNEL, true);
      scheduler = new FakeScheduler();
      timer = new TalkTimer(scheduler);
      paused = [];
      resumed = [];

      registerTalkCommand(ctx as never, {
        syncController,
        talkTimer: timer,
        getDefaultSeconds: () => DEFAULT_TALK_SECONDS,
        streamControl: {
          pauseChannelStream: (id) => {
            paused.push(id);
            return true;
          },
          resumeChannelStream: (id) => {
            resumed.push(id);
            return true;
          },
        },
      });
    });

    it("pauses and resumes by itself", async () => {
      const reply = await ctx.commands.execute("vid-talk", invoker(), { seconds: 90 });

      expect(String(reply)).toContain("Plauderpause");
      expect(paused).toEqual([CHANNEL]);
      expect(syncController.isPaused(CHANNEL)).toBe(true);

      scheduler.fire();
      expect(resumed).toEqual([CHANNEL]);
      expect(syncController.isPaused(CHANNEL)).toBe(false);
    });

    it("uses the configured default without an argument", async () => {
      const reply = await ctx.commands.execute("vid-talk", invoker(), {});
      expect(String(reply)).toContain(`${DEFAULT_TALK_SECONDS}s`);
      timer.cancel(CHANNEL);
    });

    it("does nothing when no video runs", async () => {
      syncController.setPlaying(CHANNEL, false);
      syncController.cleanupChannel(CHANNEL);
      expect(String(await ctx.commands.execute("vid-talk", invoker(), {}))).toContain("kein Video");
    });
  });
});
