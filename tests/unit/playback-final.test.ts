/**
 * Tests for the last audit round:
 * - cancellation marker + abort racing (stop during preparation)
 * - user-facing failure message (V9)
 * - per-channel temp-file sweep protection (R2)
 */
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, utimesSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  StreamCancelledError,
  isStreamCancelled,
  raceWithAbort,
  throwIfCancelled,
} from "../../src/stream/stream-cancelled";
import { spawnFfmpeg } from "../../src/stream/ffmpeg";
import { notifyPlaybackFailure, escapeHtml } from "../../src/commands/notify";
import { sweepOrphanedTempFiles } from "../../src/utils/temp-cleanup";

const loggers = { log: () => {}, debug: () => {}, error: () => {} };

describe("stream cancellation", () => {
  it("recognises the cancellation error", () => {
    expect(isStreamCancelled(new StreamCancelledError())).toBe(true);
    expect(isStreamCancelled(new Error("boom"))).toBe(false);
  });

  it("throwIfCancelled throws only for an aborted signal", () => {
    const controller = new AbortController();
    expect(() => throwIfCancelled(controller.signal)).not.toThrow();
    controller.abort();
    expect(() => throwIfCancelled(controller.signal)).toThrow(StreamCancelledError);
  });

  it("raceWithAbort rejects a pending promise when the signal aborts", async () => {
    const controller = new AbortController();
    const never = new Promise<void>(() => {});
    const raced = raceWithAbort(never, controller.signal);
    controller.abort();
    await expect(raced).rejects.toBeInstanceOf(StreamCancelledError);
  });

  it("raceWithAbort resolves normally without an abort", async () => {
    const controller = new AbortController();
    await expect(raceWithAbort(Promise.resolve(7), controller.signal)).resolves.toBe(7);
  });

  it("spawnFfmpeg refuses to start when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      spawnFfmpeg({
        streamType: "video",
        sourceUrl: "https://example.com/v",
        youtubeUrl: "https://youtube.com/watch?v=abcdefghijk",
        rtpHost: "127.0.0.1",
        rtpPort: 45000,
        payloadType: 96,
        ssrc: 1,
        bitrate: "2000k",
        signal: controller.signal,
        loggers,
      })
    ).rejects.toBeInstanceOf(StreamCancelledError);
  });
});

describe("notifyPlaybackFailure", () => {
  it("escapes HTML in label and reason", () => {
    expect(escapeHtml(`<b>"x"&y</b>`)).toBe("&lt;b&gt;&quot;x&quot;&amp;y&lt;/b&gt;");
  });

  it("posts a reply to the invoking channel with escaped text", async () => {
    const sent: Array<{ channelId: number; content: string; options?: Record<string, unknown> }> = [];
    const ok = await notifyPlaybackFailure({
      messages: {
        send: async (channelId, content, options) => {
          sent.push({ channelId, content, options });
          return { messageId: 1 };
        },
      },
      invoker: { channelId: 77, messageId: 5 },
      label: "Video <script>",
      reason: "yt-dlp exit 1",
    });

    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.channelId).toBe(77);
    expect(sent[0]!.content).toContain("&lt;script&gt;");
    expect(sent[0]!.content).toContain("yt-dlp exit 1");
    expect(sent[0]!.options).toEqual({ previews: false, replyToMessageId: 5 });
  });

  it("prefers the thread parent over an inline reply", async () => {
    const sent: Array<Record<string, unknown> | undefined> = [];
    await notifyPlaybackFailure({
      messages: { send: async (_c, _t, options) => { sent.push(options); } },
      invoker: { channelId: 77, messageId: 5, parentMessageId: 9 },
      label: "x",
      reason: "y",
    });
    expect(sent[0]).toEqual({ previews: false, parentMessageId: 9 });
  });

  it("does nothing without a message API or channel", async () => {
    expect(await notifyPlaybackFailure({ invoker: { channelId: 1 }, label: "x", reason: "y" })).toBe(false);
    const sent: unknown[] = [];
    const messages = { send: async (...args: unknown[]) => { sent.push(args); } };
    expect(await notifyPlaybackFailure({ messages, invoker: {}, label: "x", reason: "y" })).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

describe("sweepOrphanedTempFiles", () => {
  let home: string;
  let originalHome: string | undefined;
  let cacheDir: string;

  beforeEach(() => {
    originalHome = process.env.HOME;
    home = mkdtempSync(path.join(tmpdir(), "vid-sweep-"));
    process.env.HOME = home;
    cacheDir = path.join(home, ".config", "sharkord", "vid-with-friends-cache");
    mkdirSync(cacheDir, { recursive: true });
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("deletes an old orphan but keeps a protected live temp file", () => {
    const orphan = path.join(cacheDir, "temp-video-old-1.ts");
    const live = path.join(cacheDir, "temp-video-live-2.ts");
    writeFileSync(orphan, "x");
    writeFileSync(live, "x");
    const old = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(orphan, old, old);
    utimesSync(live, old, old);

    sweepOrphanedTempFiles({ protectedPaths: new Set([live]) });

    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(live)).toBe(true);
  });

  it("leaves young files alone when a minimum age is set", () => {
    const young = path.join(cacheDir, "temp-video-young-3.ts");
    writeFileSync(young, "x");

    sweepOrphanedTempFiles({ minAgeMs: 10 * 60 * 1000 });

    expect(existsSync(young)).toBe(true);
  });

  it("never touches cached downloads", () => {
    const cachedDir = path.join(cacheDir, "cached");
    mkdirSync(cachedDir, { recursive: true });
    const cached = path.join(cachedDir, "video-abcdefghijk-auto.mp4");
    writeFileSync(cached, "x");

    sweepOrphanedTempFiles();

    expect(existsSync(cached)).toBe(true);
  });
});
