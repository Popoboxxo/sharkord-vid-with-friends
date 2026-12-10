/**
 * The co-watching feature bundle: schedule, resume positions, votes, markers,
 * control attribution and the talk pause, plus the one runner that fires
 * scheduled starts and closes expired votes.
 *
 * Everything is constructed with an injected storage and clock, so the whole
 * bundle can run against `MemoryStorage` in tests with a fake clock, and
 * against `ctx.storage` in the host with the real one.
 */

import { AttributionTracker } from "./attribution";
import { MarkerStore } from "./markers";
import { ResumeStore } from "./resume-store";
import { ScheduleManager, type ScheduledSession } from "./schedule-manager";
import { TalkTimer } from "./talk-timer";
import { VoteManager, formatNoVotes, formatVoteResult, hasNoVotes } from "./vote-manager";
import { enqueueVideo, requestPlay, startIfIdle, type PlaybackDeps, type PlayRequestResult } from "./playback";
import type { KeyValueStorage } from "./storage";

export type CoWatchingOptions = {
  now?: () => number;
  /** Post a line into the channel; absent in tests and old hosts. */
  announce?: (channelId: number, text: string) => void | Promise<void>;
  /** Runner interval; a film night does not need sub-second precision. */
  intervalMs?: number;
};

/** A scheduled start that failed is retried this often, one minute apart. */
export const SCHEDULE_MAX_ATTEMPTS = 5;
export const SCHEDULE_RETRY_MS = 60_000;

export class CoWatching {
  readonly schedule: ScheduleManager;
  readonly resume: ResumeStore;
  readonly votes: VoteManager;
  readonly markers = new MarkerStore();
  readonly attribution = new AttributionTracker();
  readonly talk = new TalkTimer();

  private readonly playback: PlaybackDeps;
  private readonly announce?: CoWatchingOptions["announce"];
  private readonly now: () => number;
  private readonly intervalMs: number;
  private running = false;

  constructor(storage: KeyValueStorage, playback: PlaybackDeps, options: CoWatchingOptions = {}) {
    this.now = options.now ?? Date.now;
    this.playback = playback;
    this.announce = options.announce;
    this.intervalMs = options.intervalMs ?? 1000;
    this.schedule = new ScheduleManager(storage, this.now);
    this.resume = new ResumeStore(storage, this.now);
    this.votes = new VoteManager(this.now);
  }

  /** Read persisted schedules and resume positions back (onLoad). */
  async restore(): Promise<void> {
    const [schedules, positions] = await Promise.all([this.schedule.restore(), this.resume.restore()]);
    this.playback.loggers.log(
      `[cowatch] Restored ${schedules} schedule(s) and ${positions} resume position(s)`
    );
  }

  /**
   * One pass of the runner: fire due schedules, close expired votes.
   * Re-entrant calls are ignored; a slow yt-dlp resolution must not stack.
   */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.schedule.checkDue((session) => this.startScheduled(session));

      for (const closed of this.votes.closeDue()) {
        await this.finishVote(closed.channelId, closed.result);
      }
    } finally {
      this.running = false;
    }
  }

  /**
   * A ballot is over: name the winner and start it through the same path as an
   * explicit play (requestPlay). A ballot without a single vote starts nothing
   * and says so. closeDue() already removed the ballot, so a cancelled poll
   * never reaches this.
   */
  private async finishVote(channelId: number, result: Parameters<typeof formatVoteResult>[0]): Promise<void> {
    if (hasNoVotes(result)) {
      await this.announce?.(channelId, formatNoVotes());
      return;
    }

    // formatVoteResult names the winner and its vote count ("Gewinner: … (2 Stimmen)").
    await this.announce?.(channelId, formatVoteResult(result));
    await this.play(channelId, result.winner.index, result.winner.url);
  }

  /** The shared play path; returns what it did for the caller's message. */
  private play(channelId: number, userId: number, query: string): Promise<PlayRequestResult> {
    return requestPlay(this.playback, channelId, userId, query);
  }

  /** Start the runner interval; returns the stop function. */
  startRunner(): () => void {
    const timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    (timer as { unref?: () => void }).unref?.();
    return () => clearInterval(timer);
  }

  /** Cancel the talk timers etc. (onUnload). */
  dispose(): void {
    this.talk.cancelAll();
  }

  private async startScheduled(session: ScheduledSession): Promise<void> {
    let added = 0;
    for (const url of session.urls) {
      const item = await enqueueVideo(this.playback, session.channelId, session.createdBy, url);
      if (item) added++;
    }

    const hasQueue = this.playback.queueManager.getState(session.channelId).size > 0;
    if (!hasQueue) {
      this.playback.loggers.error(
        `[cowatch] Schedule for channel ${session.channelId} fired but nothing could be queued`
      );
      return;
    }

    const started = await startIfIdle(this.playback, session.channelId, session.createdBy);
    if (started || this.playback.syncController.isPlaying(session.channelId)) {
      this.playback.loggers.log(
        `[cowatch] Schedule started in channel ${session.channelId} (${added} new item(s))`
      );
      return;
    }

    // Nothing is playing and starting failed (no voice runtime yet, source
    // down). Keep the film night, retry a few times instead of dropping it.
    const attempts = (session.attempts ?? 0) + 1;
    if (attempts <= SCHEDULE_MAX_ATTEMPTS) {
      await this.schedule.schedule({
        ...session,
        startAt: this.now() + SCHEDULE_RETRY_MS,
        attempts,
      });
      this.playback.loggers.error(
        `[cowatch] Schedule start failed in channel ${session.channelId}; retry ${attempts}/${SCHEDULE_MAX_ATTEMPTS} in 60s`
      );
    } else {
      this.playback.loggers.error(
        `[cowatch] Schedule for channel ${session.channelId} gave up after ${SCHEDULE_MAX_ATTEMPTS} retries`
      );
    }
  }
}
