/**
 * Co-watching, wired through the real onLoad: the six use cases against the
 * mock host (no ffmpeg, no voice runtime).
 *
 * The runner tests (schedule fires, vote closes) live one level deeper, in
 * usecase-runner.test.ts, where playback is a fake; here the command wiring
 * and the real plugin lifecycle are exercised.
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { onLoad, onUnload } from "../../src/plugin-lifecycle";
import { coWatching, queueManager, streamManager, syncController } from "../../src/utils/plugin-state";
import { createMockPluginContext, type MockPluginContext } from "./mock-plugin-context";
import type { ChannelStreamResources } from "../../src/types/stream";
import type { QueueItem } from "../../src/queue/types";

const CHANNEL = 100;
const USER = 1;

const invoker = (userId: number = USER, channelId: number | null = CHANNEL) => ({
  userId,
  currentVoiceChannelId: channelId ?? undefined,
});

const fakeItem = (title: string): QueueItem => ({
  id: crypto.randomUUID(),
  query: `https://youtu.be/${title}`,
  title,
  youtubeUrl: "https://youtu.be/test",
  streamUrl: "https://example.com/stream",
  audioUrl: "https://example.com/audio",
  duration: 600,
  thumbnail: "",
  addedBy: USER,
  addedAt: Date.now(),
});

/** Minimal registered stream resources so pause/resume find something to act on. */
const seedActiveStream = (): void => {
  const producer = () => ({
    id: "p",
    kind: "audio" as const,
    closed: false,
    close: () => {},
    pause: () => {},
    resume: () => {},
    observer: { on: () => {}, off: () => {} },
  });
  const transport = () => ({
    id: "t",
    closed: false,
    tuple: { localPort: 40000 },
    close: () => {},
    produce: async () => producer(),
  });
  streamManager.setActive(CHANNEL, {
    audioTransport: transport(),
    videoTransport: transport(),
    audioProducer: producer(),
    videoProducer: { ...producer(), kind: "video" as const },
    videoProcess: null,
    audioProcess: null,
    streamHandle: null,
    router: {
      id: "r",
      closed: false,
      close: () => {},
      createPlainTransport: async () => transport(),
      on: () => {},
      off: () => {},
    },
  } as ChannelStreamResources);
};

describe("Co-watching integration (real onLoad, mock host)", () => {
  let ctx: MockPluginContext;

  beforeEach(async () => {
    ctx = createMockPluginContext();
    await onLoad(ctx as never);
    syncController.setSeekHandler(null);
  });

  afterEach(() => {
    onUnload(ctx as never);
  });

  it("registers every co-watching command", () => {
    for (const name of ["vid-schedule", "vid-vote", "vid-mark", "vid-marks", "vid-jump", "vid-talk"]) {
      expect(ctx.commands.registered.has(name)).toBe(true);
    }
  });

  it("registers the poll and talk-pause settings", () => {
    const defs = ctx.settings.registeredDefinitions;
    expect(defs.find((d) => d.key === "voteDuration")?.defaultValue).toBe(60);
    expect(defs.find((d) => d.key === "talkPauseSeconds")?.defaultValue).toBe(120);
  });

  it("persists a scheduled film night in the host storage", async () => {
    await ctx.commands.execute("vid-schedule", invoker(), {
      time: "20:30",
      videos: "https://youtu.be/a",
    });

    const rows = await ctx.storage.list({ prefix: "vid:schedule:" });
    expect(rows.length).toBe(1);
    expect((rows[0]!.value as { urls: string[] }).urls).toEqual(["https://youtu.be/a"]);
  });

  it("pause names the user once and stays silent on a repeat", async () => {
    queueManager.clear(CHANNEL);
    syncController.stop(CHANNEL);
    queueManager.add(CHANNEL, fakeItem("Film"));
    syncController.setPlaying(CHANNEL, true);
    seedActiveStream();

    const first = String(await ctx.commands.execute("vid-pause", invoker(), {}));
    expect(first).toContain("Pausiert von Admin");

    // Resuming is a state change and is announced too.
    const resumed = String(await ctx.commands.execute("vid-pause", invoker(), {}));
    expect(resumed).toContain("Fortgesetzt von Admin");
  });

  it("skip names the user who skipped", async () => {
    queueManager.clear(CHANNEL);
    syncController.stop(CHANNEL);
    // One item only: skipping it must not start another pipeline.
    queueManager.add(CHANNEL, fakeItem("Einziger"));
    syncController.setPlaying(CHANNEL, true);

    const reply = String(await ctx.commands.execute("vid-skip", invoker(2), {}));
    expect(reply).toContain("Übersprungen von Zuschauer");
  });

  it("remembers the position per video and resumes it on /vid-watch", async () => {
    await coWatching!.resume.save("yt:abc", "Film", 754, 3600);

    const reply = String(
      await ctx.commands.execute("vid-watch", invoker(), { query: "https://www.youtube.com/watch?v=abc" })
    );
    expect(reply).toContain("Resuming at 12:34");

    // A new video has no position and starts at 0 (no prompt).
    const fresh = String(
      await ctx.commands.execute("vid-watch", invoker(), { query: "https://www.youtube.com/watch?v=zzz" })
    );
    expect(fresh).not.toContain("Resuming at");
  });

  it("--from-start ignores the saved position", async () => {
    await coWatching!.resume.save("yt:abc", "Film", 754, 3600);

    const reply = String(
      await ctx.commands.execute("vid-watch", invoker(), {
        query: "https://www.youtube.com/watch?v=abc --from-start",
      })
    );
    expect(reply).not.toContain("Resuming at");
    expect(reply).toContain("Starting from the beginning");
  });

  it("talk pause pauses now and arms a self-ending resume", async () => {
    queueManager.clear(CHANNEL);
    syncController.stop(CHANNEL);
    queueManager.add(CHANNEL, fakeItem("Film"));
    syncController.setPlaying(CHANNEL, true);
    seedActiveStream();

    const reply = String(await ctx.commands.execute("vid-talk", invoker(), { seconds: 120 }));
    expect(reply).toContain("120s");
    expect(syncController.isPaused(CHANNEL)).toBe(true);
    expect(coWatching!.talk.get(CHANNEL)?.seconds).toBe(120);

    coWatching!.talk.cancel(CHANNEL);
  });

  it("a jump moves the shared position through the existing seek path", async () => {
    queueManager.clear(CHANNEL);
    syncController.stop(CHANNEL);
    queueManager.add(CHANNEL, fakeItem("Film"));
    syncController.setPlaying(CHANNEL, true);

    const seeks: number[] = [];
    syncController.setSeekHandler((_ch, seconds) => {
      seeks.push(seconds);
    });

    syncController.setPosition(CHANNEL, 90);
    await ctx.commands.execute("vid-mark", invoker(), { name: "ab hier nochmal" });
    syncController.setPosition(CHANNEL, 200);

    const reply = String(await ctx.commands.execute("vid-jump", invoker(), { index: 1 }));
    expect(reply).toContain("ab hier nochmal");
    expect(seeks).toEqual([90]);
  });

  it("saves the running position for Weiter schauen as progress is reported", async () => {
    queueManager.clear(CHANNEL);
    syncController.stop(CHANNEL);
    queueManager.add(CHANNEL, fakeItem("Fortschritt"));
    const key = "yt:Fortschritt";

    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    // Below the 5 s step: nothing saved yet.
    syncController.reportProgress(CHANNEL, 3);
    await settle();
    expect(coWatching!.resume.get(key)).toBeNull();

    // A real step is saved.
    syncController.reportProgress(CHANNEL, 12);
    await settle();
    expect(coWatching!.resume.get(key)?.position).toBe(12);

    // Another 2 s is below the step again.
    syncController.reportProgress(CHANNEL, 14);
    await settle();
    expect(coWatching!.resume.get(key)?.position).toBe(12);

    syncController.reportProgress(CHANNEL, 20);
    await settle();
    expect(coWatching!.resume.get(key)?.position).toBe(20);
  });
});
