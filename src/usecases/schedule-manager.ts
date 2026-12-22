/**
 * Scheduled film night: pre-fill the queue and start at a wall-clock time.
 *
 * One schedule per voice channel, persisted through `ctx.storage` under
 * `vid:schedule:<channelId>` so it survives a server restart. The manager is
 * pure logic (no timers of its own): the lifecycle polls `checkDue` and starts
 * playback, tests call it with a fixed clock.
 */

import type { KeyValueStorage } from "./storage";

export const SCHEDULE_KEY_PREFIX = "vid:schedule:";

export type ScheduledSession = {
  channelId: number;
  /** Epoch ms at which playback should start (server local time). */
  startAt: number;
  /** Video URLs to play in order; the first one starts, the rest queue. */
  urls: string[];
  createdBy: number;
  createdAt: number;
  /** Failed start attempts so far (a retry keeps the film night alive). */
  attempts?: number;
};

export const scheduleKey = (channelId: number): string => `${SCHEDULE_KEY_PREFIX}${channelId}`;

/** `20:30` -> { hours: 20, minutes: 30 }; anything else is null. */
export const parseClockTime = (text: string): { hours: number; minutes: number } | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
};

/**
 * The next time the clock shows `hours:minutes`, in server local time:
 * today when it is still ahead, tomorrow when it already passed.
 */
export const nextOccurrence = (now: number, hours: number, minutes: number): number => {
  const current = new Date(now);
  const candidate = new Date(
    current.getFullYear(),
    current.getMonth(),
    current.getDate(),
    hours,
    minutes,
    0,
    0
  );
  if (candidate.getTime() <= now) candidate.setDate(candidate.getDate() + 1);
  return candidate.getTime();
};

const pad2 = (value: number): string => String(value).padStart(2, "0");

/** `20:30` for a timestamp, server local time. */
export const formatClock = (epochMs: number): string => {
  const date = new Date(epochMs);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

/** `HH:MM` for a duration in seconds (rounds down), e.g. 754 -> `12:34`. */
export const formatDurationClock = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
};

export class ScheduleManager {
  private readonly entries = new Map<number, ScheduledSession>();
  private readonly storage: KeyValueStorage;
  private readonly now: () => number;

  constructor(storage: KeyValueStorage, now: () => number = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  /** Reload persisted schedules (called once in onLoad). Returns the count. */
  async restore(): Promise<number> {
    const rows = await this.storage.list({ prefix: SCHEDULE_KEY_PREFIX, limit: 1000 });
    for (const row of rows) {
      const session = row.value as ScheduledSession | undefined;
      if (
        session &&
        typeof session.channelId === "number" &&
        Number.isFinite(session.startAt) &&
        Array.isArray(session.urls)
      ) {
        this.entries.set(session.channelId, session);
      }
    }
    return this.entries.size;
  }

  get(channelId: number): ScheduledSession | null {
    return this.entries.get(channelId) ?? null;
  }

  list(): ScheduledSession[] {
    return [...this.entries.values()].sort((a, b) => a.startAt - b.startAt);
  }

  /** Store (or replace) the schedule of a channel and persist it. */
  async schedule(session: ScheduledSession): Promise<void> {
    this.entries.set(session.channelId, session);
    await this.storage.set(scheduleKey(session.channelId), session);
  }

  async cancel(channelId: number): Promise<boolean> {
    const had = this.entries.delete(channelId);
    await this.storage.delete(scheduleKey(channelId));
    return had;
  }

  /** Epoch ms of the next due schedule, or null when none is planned. */
  nextDueAt(): number | null {
    const next = this.list()[0];
    return next ? next.startAt : null;
  }

  /**
   * Fire every schedule whose start time has passed, at most once each.
   *
   * The entry is removed (and its storage row deleted) *before* the callback
   * runs: a slow start must not fire twice, and a restart after firing must not
   * replay the film night.
   */
  async checkDue(onStart: (session: ScheduledSession) => void | Promise<void>): Promise<ScheduledSession[]> {
    const now = this.now();
    const due = this.list().filter((session) => session.startAt <= now);
    const fired: ScheduledSession[] = [];
    for (const session of due) {
      this.entries.delete(session.channelId);
      await this.storage.delete(scheduleKey(session.channelId));
      fired.push(session);
      try {
        await onStart(session);
      } catch {
        // The caller logs; one broken start must not stop the others.
      }
    }
    return fired;
  }
}
