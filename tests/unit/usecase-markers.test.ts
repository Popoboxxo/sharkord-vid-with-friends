/**
 * Use case 5: Marker.
 *
 * Set a named marker at the current position, list them, and jump to one -
 * the jump goes through the existing seek path, so it moves everyone.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { MarkerStore } from "../../src/usecases/markers";
import { registerMarkerCommands } from "../../src/commands/markers";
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

describe("Marker: markers", () => {
  let markers: MarkerStore;

  beforeEach(() => {
    markers = new MarkerStore();
  });

  it("numbers markers per channel and keeps the position", () => {
    const first = markers.add(CHANNEL, "ab hier nochmal", 123.9, 7);
    const second = markers.add(CHANNEL, "Witz", 200, 8);

    expect(first).toMatchObject({ index: 1, name: "ab hier nochmal", position: 123 });
    expect(second.index).toBe(2);
  });

  it("caps the name and falls back for an empty one", () => {
    expect(markers.add(1, "x".repeat(100), 0, 7).name.length).toBe(40);
    expect(markers.add(1, "   ", 0, 7).name).toBe("Marker");
  });

  it("lists markers of one channel only", () => {
    markers.add(1, "a", 10, 7);
    markers.add(2, "b", 20, 7);

    expect(markers.list(1).map((m) => m.name)).toEqual(["a"]);
    expect(markers.list(2).map((m) => m.name)).toEqual(["b"]);
  });

  it("looks a marker up by number", () => {
    markers.add(CHANNEL, "a", 10, 7);
    markers.add(CHANNEL, "b", 20, 7);

    expect(markers.get(CHANNEL, 2)?.name).toBe("b");
    expect(markers.get(CHANNEL, 9)).toBeNull();
  });

  describe("/vid-mark, /vid-marks, /vid-jump", () => {
    let ctx: MockPluginContext;
    let queueManager: QueueManager;
    let syncController: SyncController;
    let seekTargets: number[];

    beforeEach(() => {
      ctx = createMockPluginContext();
      queueManager = new QueueManager();
      syncController = new SyncController(queueManager, async () => {});
      seekTargets = [];
      syncController.setSeekHandler((_channelId, seconds) => {
        seekTargets.push(seconds);
      });
      registerMarkerCommands(ctx as never, markers, syncController);
    });

    it("sets a marker at the current position", async () => {
      queueManager.add(CHANNEL, makeItem());
      syncController.setPlaying(CHANNEL, true);
      syncController.setPosition(CHANNEL, 754);

      const reply = await ctx.commands.execute("vid-mark", invoker(), { name: "ab hier nochmal" });

      expect(String(reply)).toContain("ab hier nochmal");
      expect(String(reply)).toContain("12:34");
      expect(markers.get(CHANNEL, 1)?.position).toBe(754);
    });

    it("refuses to mark while nothing plays", async () => {
      expect(String(await ctx.commands.execute("vid-mark", invoker(), { name: "x" }))).toContain("kein Video");
    });

    it("lists the markers", async () => {
      markers.add(CHANNEL, "ab hier nochmal", 754, 7);
      markers.add(CHANNEL, "Witz", 800, 8);

      const reply = String(await ctx.commands.execute("vid-marks", invoker(), {}));
      expect(reply).toContain("1. ab hier nochmal @ 12:34");
      expect(reply).toContain("2. Witz @ 13:20");
    });

    it("says so when there are no markers", async () => {
      expect(String(await ctx.commands.execute("vid-marks", invoker(), {}))).toContain("keine Marker");
    });

    it("jumps through the seek path for everyone", async () => {
      queueManager.add(CHANNEL, makeItem());
      syncController.setPlaying(CHANNEL, true);
      markers.add(CHANNEL, "ab hier nochmal", 300, 7);

      const reply = await ctx.commands.execute("vid-jump", invoker(), { index: 1 });

      expect(seekTargets).toEqual([300]);
      expect(String(reply)).toContain("Springe zu ab hier nochmal");
    });

    it("reports an unknown marker number", async () => {
      expect(String(await ctx.commands.execute("vid-jump", invoker(), { index: 9 }))).toContain("Kein Marker 9");
    });
  });
});
