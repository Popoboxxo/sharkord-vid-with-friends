/**
 * Plauderpause: pause the video for X seconds and resume by itself.
 *
 * The point is that nobody has to remember to press resume. The timer is owned
 * by a `TalkTimer` that can be cancelled, so a manual resume or a stop does not
 * get a surprise resume later. One timer per voice channel.
 *
 * The scheduler is injectable so tests fire the timer deterministically
 * instead of sleeping for real seconds.
 */

export const DEFAULT_TALK_SECONDS = 120;
export const MAX_TALK_SECONDS = 3600;

export type TalkPauseHandle = {
  channelId: number;
  seconds: number;
  endsAt: number;
};

export type TimerScheduler = {
  setTimeout: (handler: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
};

const systemScheduler: TimerScheduler = {
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: (timer) => clearTimeout(timer),
};

type Pending = TalkPauseHandle & { timer: ReturnType<typeof setTimeout> };

export class TalkTimer {
  private readonly pending = new Map<number, Pending>();
  private readonly scheduler: TimerScheduler;

  constructor(scheduler: TimerScheduler = systemScheduler) {
    this.scheduler = scheduler;
  }

  /** Start (or replace) a talk pause; `onEnd` runs once when it expires. */
  start(
    channelId: number,
    seconds: number,
    onEnd: (channelId: number) => void,
    now: () => number = Date.now
  ): TalkPauseHandle {
    this.cancel(channelId);
    const clamped = Math.max(1, Math.min(MAX_TALK_SECONDS, Math.floor(seconds)));
    const timer = this.scheduler.setTimeout(() => {
      this.pending.delete(channelId);
      onEnd(channelId);
    }, clamped * 1000);
    // Never keep the process alive just for a talk pause.
    (timer as { unref?: () => void }).unref?.();
    const handle: TalkPauseHandle = { channelId, seconds: clamped, endsAt: now() + clamped * 1000 };
    this.pending.set(channelId, { ...handle, timer });
    return handle;
  }

  get(channelId: number): TalkPauseHandle | null {
    const entry = this.pending.get(channelId);
    if (!entry) return null;
    return { channelId: entry.channelId, seconds: entry.seconds, endsAt: entry.endsAt };
  }

  /** Cancel a pending talk pause; returns whether one was running. */
  cancel(channelId: number): boolean {
    const entry = this.pending.get(channelId);
    if (!entry) return false;
    this.scheduler.clearTimeout(entry.timer);
    this.pending.delete(channelId);
    return true;
  }

  cancelAll(): void {
    for (const entry of this.pending.values()) this.scheduler.clearTimeout(entry.timer);
    this.pending.clear();
  }
}

/** Deterministic scheduler for tests: fire() runs every armed timer. */
export class FakeScheduler implements TimerScheduler {
  private nextId = 1;
  private readonly armed = new Map<number, () => void>();

  setTimeout(handler: () => void): ReturnType<typeof setTimeout> {
    const id = this.nextId++;
    this.armed.set(id, handler);
    return id as unknown as ReturnType<typeof setTimeout>;
  }

  clearTimeout(timer: ReturnType<typeof setTimeout>): void {
    this.armed.delete(timer as unknown as number);
  }

  /** Run all armed timers (in arm order) and clear them. */
  fire(): void {
    const handlers = [...this.armed.values()];
    this.armed.clear();
    for (const handler of handlers) handler();
  }

  get size(): number {
    return this.armed.size;
  }
}
