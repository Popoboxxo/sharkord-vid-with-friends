/**
 * Use case 3: Weiterschauen.
 *
 * Position per video (stable video id, not per queue entry), offered again
 * when the same video is requested; a new video starts at 0.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { RESUME_MIN_SECONDS, ResumeStore, resumeKey } from "../../src/usecases/resume-store";
import { MemoryStorage } from "../../src/usecases/storage";
import { videoKeyFor } from "../../src/usecases/video-key";
import { formatDurationClock } from "../../src/utils/time-format";

const clock = (seconds: number) => formatDurationClock(seconds);

describe("Weiterschauen: resume positions", () => {
  let storage: MemoryStorage;
  let store: ResumeStore;

  beforeEach(() => {
    storage = new MemoryStorage();
    store = new ResumeStore(storage, () => 1000);
  });

  it("offers the last position for the same video", async () => {
    await store.save("yt:abc", "Film", 754, 3600);

    expect(store.promptFor("yt:abc", clock)).toBe("Weiter bei 12:34? /vid-resume");
  });

  it("starts a new video at 0: no prompt for a video never played", () => {
    expect(store.get("yt:new")).toBeNull();
    expect(store.promptFor("yt:new", clock)).toBeNull();
  });

  it("keeps positions of different videos apart", async () => {
    await store.save("yt:a", "A", 100, 600);
    await store.save("yt:b", "B", 200, 600);

    expect(store.get("yt:a")?.position).toBe(100);
    expect(store.get("yt:b")?.position).toBe(200);
  });

  it("drops positions near the start instead of prompting to resume at 2s", async () => {
    await store.save("yt:a", "A", 100, 600);
    expect(await store.save("yt:a", "A", RESUME_MIN_SECONDS - 1, 600)).toBe(false);
    expect(store.promptFor("yt:a", clock)).toBeNull();
  });

  it("survives a restart through the plugin storage", async () => {
    await store.save("yt:abc", "Film", 754, 3600);
    expect(await storage.get(resumeKey("yt:abc"))).toBeDefined();

    const restarted = new ResumeStore(storage, () => 2000);
    expect(await restarted.restore()).toBe(1);
    expect(restarted.promptFor("yt:abc", clock)).toBe("Weiter bei 12:34? /vid-resume");
  });

  it("clears a position when the video is finished", async () => {
    await store.save("yt:abc", "Film", 754, 3600);
    await store.clear("yt:abc");
    expect(store.promptFor("yt:abc", clock)).toBeNull();
  });
});

describe("Weiterschauen: video identity", () => {
  it("uses the YouTube id, so a re-added link hits the same position", () => {
    expect(videoKeyFor("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("yt:dQw4w9WgXcQ");
    expect(videoKeyFor("https://youtu.be/dQw4w9WgXcQ?t=30")).toBe("yt:dQw4w9WgXcQ");
    expect(videoKeyFor("https://youtube.com/watch?list=x&v=dQw4w9WgXcQ")).toBe("yt:dQw4w9WgXcQ");
  });

  it("normalizes other links and search terms", () => {
    expect(videoKeyFor("https://Example.com/Video.m3u8#frag")).toBe("url:https://example.com/video.m3u8");
    expect(videoKeyFor("  Blender Film  ")).toBe("search:blender film");
  });
});
