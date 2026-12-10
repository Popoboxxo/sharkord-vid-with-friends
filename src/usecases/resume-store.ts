/**
 * Weiter schauen: last position per video, keyed by the video's stable id.
 *
 * Stored under `vid:resume:<videoKey>` in the plugin storage so it survives a
 * restart (one entry per video - the prefix is the videoKey -> position map).
 * A video that was never played has no entry and starts at 0.
 *
 * The map is bounded: every write first drops entries older than
 * RESUME_MAX_AGE_MS, so a position from months ago never comes back.
 */

import type { KeyValueStorage } from "./storage";

export const RESUME_KEY_PREFIX = "vid:resume:";

/** Below this the position is not worth a prompt; the video effectively starts over. */
export const RESUME_MIN_SECONDS = 5;

/** Entries older than 30 days are pruned whenever the map is written. */
export const RESUME_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** A position this close to the end means "finished", not "resume here". */
export const RESUME_END_MARGIN_SECONDS = 5;

export type ResumeEntry = {
  videoId: string;
  title: string;
  position: number;
  duration: number;
  updatedAt: number;
};

export const resumeKey = (videoId: string): string => `${RESUME_KEY_PREFIX}${videoId}`;

/**
 * A stored row is only usable when it really is an entry: anything else
 * (a string, null, an object from an older layout) is ignored instead of
 * crashing the restore.
 */
const isResumeEntry = (value: unknown): value is ResumeEntry => {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ResumeEntry>;
  return (
    typeof entry.videoId === "string" &&
    entry.videoId.length > 0 &&
    typeof entry.position === "number" &&
    Number.isFinite(entry.position)
  );
};

export class ResumeStore {
  private readonly entries = new Map<string, ResumeEntry>();
  private readonly storage: KeyValueStorage;
  private readonly now: () => number;

  constructor(storage: KeyValueStorage, now: () => number = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  async restore(): Promise<number> {
    let rows: { key: string; value: unknown }[] = [];
    try {
      rows = await this.storage.list({ prefix: RESUME_KEY_PREFIX, limit: 1000 });
    } catch {
      // A broken storage must not keep the plugin from loading.
      return 0;
    }
    for (const row of rows) {
      if (!isResumeEntry(row.value)) continue;
      this.entries.set(row.value.videoId, {
        ...row.value,
        position: Math.max(0, Math.floor(row.value.position)),
      });
    }
    return this.entries.size;
  }

  get(videoId: string): ResumeEntry | null {
    return this.entries.get(videoId) ?? null;
  }

  /** Saved position in seconds (0 when there is none). */
  peek(videoId: string): number {
    return this.entries.get(videoId)?.position ?? 0;
  }

  /**
   * The position a video should start at, or 0. A position within the last
   * few seconds of a known duration is a finished video, not a resume point.
   */
  resumeAt(videoId: string, duration: number): number {
    const entry = this.entries.get(videoId);
    if (!entry || entry.position < RESUME_MIN_SECONDS) return 0;
    if (duration > 0 && entry.position >= duration - RESUME_END_MARGIN_SECONDS) return 0;
    return entry.position;
  }

  /** Save a position; positions near the start are dropped instead of stored. */
  async save(videoId: string, title: string, position: number, duration: number): Promise<boolean> {
    if (!Number.isFinite(position) || position < RESUME_MIN_SECONDS) {
      await this.clear(videoId);
      return false;
    }
    await this.prune();
    const entry: ResumeEntry = {
      videoId,
      title,
      position: Math.floor(position),
      duration: Number.isFinite(duration) ? Math.floor(duration) : 0,
      updatedAt: this.now(),
    };
    this.entries.set(videoId, entry);
    await this.storage.set(resumeKey(videoId), entry);
    return true;
  }

  /**
   * Drop every position older than RESUME_MAX_AGE_MS. Runs on each write, so
   * the map cannot grow forever; returns how many stored rows were removed.
   */
  async prune(): Promise<number> {
    const cutoff = this.now() - RESUME_MAX_AGE_MS;
    let rows: { key: string; value: unknown }[] = [];
    try {
      rows = await this.storage.list({ prefix: RESUME_KEY_PREFIX, limit: 1000 });
    } catch {
      return 0;
    }

    let removed = 0;
    for (const row of rows) {
      const value = row.value as Partial<ResumeEntry> | null;
      const updatedAt = value && typeof value === "object" ? value.updatedAt : undefined;
      if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || updatedAt >= cutoff) continue;
      try {
        await this.storage.delete(row.key);
      } catch {
        continue;
      }
      if (typeof value?.videoId === "string") this.entries.delete(value.videoId);
      removed++;
    }

    // Entries that only exist in memory (an earlier write failed) age out too.
    for (const [videoId, entry] of [...this.entries]) {
      if (entry.updatedAt < cutoff) this.entries.delete(videoId);
    }
    return removed;
  }

  async clear(videoId: string): Promise<void> {
    if (this.entries.delete(videoId)) {
      await this.storage.delete(resumeKey(videoId));
    }
  }

  /**
   * The line shown when the same video is requested again, or null when there
   * is nothing to offer. `formatClock` keeps the module free of a formatter
   * dependency (`12:34` style).
   */
  promptFor(videoId: string, formatClock: (seconds: number) => string): string | null {
    const entry = this.entries.get(videoId);
    if (!entry) return null;
    return `Weiter bei ${formatClock(entry.position)}? /vid-resume`;
  }
}
