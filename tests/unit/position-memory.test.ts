/**
 * Position memory: the saved position survives an evening, is applied on
 * start, can be ignored with --from-start, and the map stays bounded.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import {
  RESUME_MAX_AGE_MS,
  RESUME_MIN_SECONDS,
  ResumeStore,
  resumeKey,
} from "../../src/usecases/resume-store";
import { MemoryStorage } from "../../src/usecases/storage";

const DAY = 24 * 60 * 60 * 1000;

describe("Position memory: persistence and pruning", () => {
  let now: number;
  let storage: MemoryStorage;
  let store: ResumeStore;

  beforeEach(() => {
    now = 1_000_000_000;
    storage = new MemoryStorage();
    store = new ResumeStore(storage, () => now);
  });

  it("keeps the position across a restart", async () => {
    await store.save("yt:abc", "Film", 754, 3600);

    const restarted = new ResumeStore(storage, () => now + 1000);
    expect(await restarted.restore()).toBe(1);
    expect(restarted.get("yt:abc")?.position).toBe(754);
  });

  it("stores the map under the vid:resume: key prefix", async () => {
    await store.save("yt:abc", "Film", 754, 3600);

    const rows = await storage.list({ prefix: "vid:resume:" });
    expect(rows.map((row) => row.key)).toEqual([resumeKey("yt:abc")]);
  });

  it("drops positions older than 30 days when the map is written", async () => {
    await store.save("yt:old", "Old", 300, 600);
    expect((await storage.list({ prefix: "vid:resume:" })).length).toBe(1);

    // 31 days later another video is saved: the old entry must go.
    now += 31 * DAY;
    await store.save("yt:new", "New", 100, 600);

    const rows = await storage.list({ prefix: "vid:resume:" });
    expect(rows.map((row) => (row.value as { videoId: string }).videoId)).toEqual(["yt:new"]);
    expect(store.get("yt:old")).toBeNull();
  });

  it("keeps entries just inside the 30-day window", async () => {
    await store.save("yt:recent", "Recent", 300, 600);

    now += RESUME_MAX_AGE_MS - DAY;
    await store.save("yt:new", "New", 100, 600);

    expect(store.get("yt:recent")?.position).toBe(300);
  });

  it("prune() reports how many stored rows it removed", async () => {
    await store.save("yt:a", "A", 300, 600);
    await store.save("yt:b", "B", 300, 600);
    now += 31 * DAY;

    expect(await store.prune()).toBe(2);
    expect((await storage.list({ prefix: "vid:resume:" })).length).toBe(0);
  });

  it("survives malformed storage content", async () => {
    await storage.set(resumeKey("yt:broken"), "not an entry");
    await storage.set(resumeKey("yt:null"), null);
    await storage.set(resumeKey("yt:nan"), { videoId: "yt:nan", position: "twelve" });
    await storage.set(resumeKey("yt:ok"), {
      videoId: "yt:ok",
      title: "Ok",
      position: 120,
      duration: 600,
      updatedAt: now,
    });

    const restored = new ResumeStore(storage, () => now);
    expect(await restored.restore()).toBe(1);
    expect(restored.get("yt:ok")?.position).toBe(120);
    expect(restored.get("yt:broken")).toBeNull();

    // Writing over the broken rows still works.
    await restored.save("yt:new", "New", 60, 600);
    expect(restored.get("yt:new")?.position).toBe(60);
  });

  it("does not crash when the storage itself throws", async () => {
    const broken = {
      get: async () => {
        throw new Error("storage down");
      },
      set: async () => {
        throw new Error("storage down");
      },
      delete: async () => {
        throw new Error("storage down");
      },
      list: async () => {
        throw new Error("storage down");
      },
    };
    const restored = new ResumeStore(broken, () => now);
    expect(await restored.restore()).toBe(0);
    expect(await restored.prune()).toBe(0);
  });
});

describe("Position memory: resumeAt", () => {
  let now: number;
  let store: ResumeStore;

  beforeEach(() => {
    now = 1_000_000_000;
    store = new ResumeStore(new MemoryStorage(), () => now);
  });

  it("resumes a known video at its saved position", async () => {
    await store.save("yt:abc", "Film", 754, 3600);
    expect(store.resumeAt("yt:abc", 3600)).toBe(754);
  });

  it("starts at 0 for an unknown video", () => {
    expect(store.resumeAt("yt:new", 600)).toBe(0);
  });

  it("starts at 0 when the saved position is basically the end", async () => {
    await store.save("yt:abc", "Film", 598, 600);
    expect(store.resumeAt("yt:abc", 600)).toBe(0);
  });

  it("ignores positions below the minimum", async () => {
    await store.save("yt:abc", "Film", RESUME_MIN_SECONDS - 1, 600);
    expect(store.resumeAt("yt:abc", 600)).toBe(0);
    expect(store.get("yt:abc")).toBeNull();
  });
});
