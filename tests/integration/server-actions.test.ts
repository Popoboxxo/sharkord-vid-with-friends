/**
 * Integration tests for the server actions `vid:state` / `vid:control`
 * (host role model, seek clamping, snapshot fields).
 *
 * The actions are registered by src/server/index.ts onLoad; the heavy
 * dependencies (queue/stream/sync) are the real singletons from
 * src/utils/plugin-state, seeded directly, so no ffmpeg or voice runtime is
 * involved.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { onLoad } from "../../src/server/index";
import { queueManager, syncController } from "../../src/utils/plugin-state";
import type { QueueItem } from "../../src/queue/types";
import { createMockPluginContext, type MockPluginContext } from "./mock-plugin-context";

const CHANNEL_ID = 100;
const HOST_ID = 1;
const VIEWER_ID = 2;

const makeInvoker = (userId: number, channelId: number | null = CHANNEL_ID) => ({
  userId,
  currentVoiceChannelId: channelId ?? undefined,
});

const fakeItem = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  id: overrides.id ?? crypto.randomUUID(),
  query: overrides.query ?? "https://youtube.com/watch?v=test",
  title: overrides.title ?? "Test Video",
  youtubeUrl: overrides.youtubeUrl ?? "https://youtube.com/watch?v=test",
  streamUrl: overrides.streamUrl ?? "https://example.com/stream",
  audioUrl: overrides.audioUrl ?? "https://example.com/audio",
  duration: overrides.duration ?? 180,
  thumbnail: overrides.thumbnail ?? "https://example.com/thumb.jpg",
  addedBy: overrides.addedBy ?? HOST_ID,
  addedAt: overrides.addedAt ?? Date.now(),
});

type ActionMap = Map<string, { name: string; executes: (...a: unknown[]) => Promise<unknown> }>;

const callAction = async (ctx: MockPluginContext, name: string, invoker: unknown, payload?: unknown) => {
  const action = (ctx.actions.registered as ActionMap).get(name);
  if (!action) throw new Error(`action ${name} not registered`);
  return action.executes(invoker, payload);
};

describe("Server actions: vid:state / vid:control", () => {
  let ctx: MockPluginContext;

  beforeEach(async () => {
    ctx = createMockPluginContext();
    await onLoad(ctx as never);
    // No real pipeline in these tests: the seek handler restarts streaming,
    // which is covered by the SyncController unit tests instead.
    syncController.setSeekHandler(null);
  });

  const seedPlaying = (duration = 180) => {
    queueManager.add(CHANNEL_ID, fakeItem({ duration }));
    syncController.setPlaying(CHANNEL_ID, true);
    syncController.setHostUserId(CHANNEL_ID, HOST_ID);
  };

  describe("vid:state snapshot", () => {
    it("includes hostUserId and position while playing", async () => {
      seedPlaying();
      syncController.setPosition(CHANNEL_ID, 42.6);

      const snap = (await callAction(ctx, "vid:state", makeInvoker(VIEWER_ID))) as Record<string, unknown>;

      expect(snap.hostUserId).toBe(HOST_ID);
      expect(snap.position).toBe(42.6);
      expect(snap.duration).toBe(180);
      expect(snap.canSeek).toBe(false);
    });

    it("reports hostUserId null and position 0 when nothing runs", async () => {
      const snap = (await callAction(ctx, "vid:state", makeInvoker(VIEWER_ID))) as Record<string, unknown>;

      expect(snap.nowPlaying).toBeNull();
      expect(snap.hostUserId).toBeNull();
      expect(snap.position).toBe(0);
    });

    it("keeps the same snapshot shape when the caller is not in voice", async () => {
      const snap = (await callAction(ctx, "vid:state", makeInvoker(VIEWER_ID, null))) as Record<string, unknown>;

      expect(snap).toMatchObject({ channelId: 0, hostUserId: null, position: 0, canSeek: false });
    });
  });

  describe("role model", () => {
    it("rejects controls from a non-host with not_host", async () => {
      seedPlaying();
      syncController.setPaused(CHANNEL_ID, false);

      const res = (await callAction(ctx, "vid:control", makeInvoker(VIEWER_ID), { op: "pause" })) as Record<string, unknown>;

      expect(res.error).toBe("not_host");
      expect(res.hostUserId).toBe(HOST_ID);
      expect(syncController.isPaused(CHANNEL_ID)).toBe(false);
    });

    it("lets the host pause and resume", async () => {
      seedPlaying();

      await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "pause" });
      expect(syncController.isPaused(CHANNEL_ID)).toBe(true);

      await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "resume" });
      expect(syncController.isPaused(CHANNEL_ID)).toBe(false);
    });

    it("rejects controls when nobody is host", async () => {
      queueManager.add(CHANNEL_ID, fakeItem());

      const res = (await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "skip" })) as Record<string, unknown>;

      expect(res.error).toBe("not_host");
      expect(queueManager.getState(CHANNEL_ID).size).toBe(1);
    });

    it("reports not_in_voice when the caller has no voice channel", async () => {
      const res = (await callAction(ctx, "vid:control", makeInvoker(HOST_ID, null), { op: "pause" })) as Record<string, unknown>;
      expect(res.error).toBe("not_in_voice");
    });

    it("host stop clears queue, host and position", async () => {
      seedPlaying();
      syncController.setPosition(CHANNEL_ID, 30);

      await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "stop" });

      const snap = (await callAction(ctx, "vid:state", makeInvoker(HOST_ID))) as Record<string, unknown>;
      expect(snap.nowPlaying).toBeNull();
      expect(snap.hostUserId).toBeNull();
      expect(snap.position).toBe(0);
      expect(queueManager.getState(CHANNEL_ID).size).toBe(0);
    });
  });

  describe("seek", () => {
    it("clamps the target to [0, duration] before handing it to the seek handler", async () => {
      seedPlaying(180);
      const targets: number[] = [];
      syncController.setSeekHandler((_ch, seconds) => targets.push(seconds));

      await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "seek", value: 500 });
      await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "seek", value: -10 });
      await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "seek", value: 90 });

      expect(targets).toEqual([180, 0, 90]);
    });

    it("returns seek_unsupported instead of throwing when the controller cannot seek", async () => {
      seedPlaying();

      const res = (await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "seek", value: 30 })) as Record<string, unknown>;

      expect(res.ok).toBe(false);
      expect(res.error).toBe("seek_unsupported");
      expect(res.snapshot).toBeDefined();
    });

    it("rejects a non-numeric target with invalid_value", async () => {
      seedPlaying();
      syncController.setSeekHandler(() => {});

      const res = (await callAction(ctx, "vid:control", makeInvoker(HOST_ID), { op: "seek", value: "abc" })) as Record<string, unknown>;

      expect(res.error).toBe("invalid_value");
    });
  });
});
