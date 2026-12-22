/**
 * Use case 1: Filmabend-Vorbereitung (/vid-schedule).
 *
 * Pure logic + command layer, no voice runtime: a schedule can be planned
 * without a running stream, fires at its time, and survives a restart because
 * it is persisted in the plugin storage.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import {
  ScheduleManager,
  nextOccurrence,
  parseClockTime,
  scheduleKey,
  type ScheduledSession,
} from "../../src/usecases/schedule-manager";
import { MemoryStorage } from "../../src/usecases/storage";
import { registerScheduleCommand } from "../../src/commands/schedule";
import { createMockPluginContext, type MockPluginContext } from "../integration/mock-plugin-context";

const CHANNEL = 42;
const USER = 7;

// 2026-12-10 19:00 server-local time.
const NOW = new Date(2026, 11, 10, 19, 0, 0).getTime();

const makeSession = (overrides: Partial<ScheduledSession> = {}): ScheduledSession => ({
  channelId: CHANNEL,
  startAt: NOW + 60_000,
  urls: ["https://youtu.be/a", "https://youtu.be/b"],
  createdBy: USER,
  createdAt: NOW,
  ...overrides,
});

const invoker = (channelId: number | null = CHANNEL) => ({
  userId: USER,
  currentVoiceChannelId: channelId ?? undefined,
});

describe("Filmabend-Vorbereitung: schedule", () => {
  let storage: MemoryStorage;
  let now: number;
  let manager: ScheduleManager;

  beforeEach(() => {
    storage = new MemoryStorage();
    now = NOW;
    manager = new ScheduleManager(storage, () => now);
  });

  it("parses HH:MM and rejects impossible clock times", () => {
    expect(parseClockTime("20:30")).toEqual({ hours: 20, minutes: 30 });
    expect(parseClockTime("7:05")).toEqual({ hours: 7, minutes: 5 });
    expect(parseClockTime("24:00")).toBeNull();
    expect(parseClockTime("20:60")).toBeNull();
    expect(parseClockTime("abend")).toBeNull();
  });

  it("picks today when the time is still ahead and tomorrow when it passed", () => {
    const later = nextOccurrence(NOW, 20, 30);
    expect(new Date(later).getDate()).toBe(10);
    expect(new Date(later).getHours()).toBe(20);

    const passed = nextOccurrence(NOW, 18, 0);
    expect(new Date(passed).getDate()).toBe(11);
  });

  it("stores a schedule without any running stream and reads it back", async () => {
    await manager.schedule(makeSession());

    expect(manager.get(CHANNEL)?.urls.length).toBe(2);
    // Persisted under a stable key, value is JSON in the storage.
    const stored = await storage.get<ScheduledSession>(scheduleKey(CHANNEL));
    expect(stored?.channelId).toBe(CHANNEL);
  });

  it("survives a restart: a fresh manager restores from the same storage", async () => {
    await manager.schedule(makeSession());

    // "Restart": new instance, same storage.
    const restarted = new ScheduleManager(storage, () => now);
    expect(await restarted.restore()).toBe(1);

    const restored = restarted.get(CHANNEL);
    expect(restored?.urls).toEqual(["https://youtu.be/a", "https://youtu.be/b"]);
    expect(restored?.createdBy).toBe(USER);
  });

  it("fires exactly once when the time is reached, not before", async () => {
    await manager.schedule(makeSession({ startAt: NOW + 60_000 }));
    const fired: ScheduledSession[] = [];
    const onStart = (session: ScheduledSession) => {
      fired.push(session);
    };

    expect(await manager.checkDue(onStart)).toEqual([]);
    expect(fired.length).toBe(0);

    now += 61_000;
    const due = await manager.checkDue(onStart);
    expect(due.length).toBe(1);
    expect(fired.length).toBe(1);

    // Second pass: the entry was consumed, no replay.
    now += 1000;
    expect(await manager.checkDue(onStart)).toEqual([]);
    expect(fired.length).toBe(1);
  });

  it("does not replay a fired schedule after a restart", async () => {
    await manager.schedule(makeSession({ startAt: NOW - 1 }));
    await manager.checkDue(() => {});

    const restarted = new ScheduleManager(storage, () => now);
    await restarted.restore();
    expect(restarted.get(CHANNEL)).toBeNull();
    expect(await restarted.checkDue(() => {})).toEqual([]);
  });

  it("cancel removes the schedule from memory and storage", async () => {
    await manager.schedule(makeSession());
    expect(await manager.cancel(CHANNEL)).toBe(true);

    expect(manager.get(CHANNEL)).toBeNull();
    expect(await storage.get(scheduleKey(CHANNEL))).toBeUndefined();
  });

  describe("/vid-schedule command", () => {
    let ctx: MockPluginContext;
    beforeEach(() => {
      ctx = createMockPluginContext();
      registerScheduleCommand(ctx as never, manager, () => now);
    });

    it("plans a film night from a time and URLs", async () => {
      const reply = await ctx.commands.execute("vid-schedule", invoker(), {
        time: "20:30",
        videos: "https://youtu.be/a https://youtu.be/b",
      });

      expect(String(reply)).toContain("20:30");
      const session = manager.get(CHANNEL);
      expect(session?.urls).toEqual(["https://youtu.be/a", "https://youtu.be/b"]);
      expect(session?.startAt).toBeGreaterThan(NOW);
    });

    it("plans a start of the existing queue when no URLs are given", async () => {
      const reply = await ctx.commands.execute("vid-schedule", invoker(), { time: "21:00" });

      expect(String(reply)).toContain("vorhandene Queue");
      expect(manager.get(CHANNEL)?.urls).toEqual([]);
    });

    it("explains the format for a bad time", async () => {
      const reply = await ctx.commands.execute("vid-schedule", invoker(), { time: "25:99" });
      expect(String(reply)).toContain("HH:MM");
      expect(manager.get(CHANNEL)).toBeNull();
    });

    it("requires a voice channel", async () => {
      await expect(
        ctx.commands.execute("vid-schedule", invoker(null), { time: "20:30" })
      ).rejects.toThrow("Sprachkanal");
    });

    it("cancel and show manage the planned night", async () => {
      await ctx.commands.execute("vid-schedule", invoker(), { time: "20:30", videos: "https://youtu.be/a" });

      expect(String(await ctx.commands.execute("vid-schedule", invoker(), { time: "show" }))).toContain("20:30");
      expect(String(await ctx.commands.execute("vid-schedule", invoker(), { time: "cancel" }))).toContain("abgesagt");
      expect(String(await ctx.commands.execute("vid-schedule", invoker(), { time: "show" }))).toContain("kein Filmabend");
    });
  });
});
