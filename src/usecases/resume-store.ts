/**
 * Weiter schauen: last position per video, keyed by the video's stable id.
 *
 * Stored under `vid:resume:<videoId>` in the plugin storage so it survives a
 * restart. A video that was never played has no entry and starts at 0.
 */

import type { KeyValueStorage } from "./storage";

export const RESUME_KEY_PREFIX = "vid:resume:";

/** Below this the position is not worth a prompt; the video effectively starts over. */
export const RESUME_MIN_SECONDS = 5;

export type ResumeEntry = {
  videoId: string;
  title: string;
  position: number;
  duration: number;
  updatedAt: number;
};

export const resumeKey = (videoId: string): string => `${RESUME_KEY_PREFIX}${videoId}`;

export class ResumeStore {
  private readonly entries = new Map<string, ResumeEntry>();
  private readonly storage: KeyValueStorage;
  private readonly now: () => number;

  constructor(storage: KeyValueStorage, now: () => number = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  async restore(): Promise<number> {
    const rows = await this.storage.list({ prefix: RESUME_KEY_PREFIX, limit: 1000 });
    for (const row of rows) {
      const entry = row.value as ResumeEntry | undefined;
      if (entry && typeof entry.videoId === "string" && Number.isFinite(entry.position)) {
        this.entries.set(entry.videoId, entry);
      }
    }
    return this.entries.size;
  }

  get(videoId: string): ResumeEntry | null {
    return this.entries.get(videoId) ?? null;
  }

  /** Save a position; positions near the start are dropped instead of stored. */
  async save(videoId: string, title: string, position: number, duration: number): Promise<boolean> {
    if (!Number.isFinite(position) || position < RESUME_MIN_SECONDS) {
      await this.clear(videoId);
      return false;
    }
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
