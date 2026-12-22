/**
 * SyncController — orchestrates queue, stream, and playback state per channel.
 *
 * Manages the "what plays when" logic:
 * - Starting streams when a video is requested
 * - Auto-advancing to the next video when current one ends (REQ-009)
 * - Handling skip, stop, pause/resume
 * - Per-channel volume tracking
 *
 * Referenced by: REQ-003, REQ-008, REQ-009, REQ-010, REQ-013, REQ-016
 */
import type { QueueManager } from "../queue/queue-manager";
import type { QueueItem } from "../queue/types";
import { DEFAULT_SETTINGS } from "../utils/constants";

// ---- Types ----

type ChannelSyncState = {
  isPlaying: boolean;
  isPaused: boolean;
  volume: number;
  /** Last known playback position in seconds (0 when unknown). */
  position: number;
  /** Offset of the current ffmpeg input (0, or the seek target). Progress is added to it. */
  positionBase: number;
  /** User who started playback, null when nothing is running / unknown. */
  hostUserId: number | null;
};

/** Function signature for starting a stream (injected dependency for testability) */
export type StartStreamFn = (channelId: number, item: QueueItem, startOffsetSeconds?: number) => Promise<void>;

/** Restarts the pipeline at a given position; absent when the controller cannot seek. */
export type SeekHandler = (channelId: number, positionSeconds: number) => void;

/**
 * Decides where a video starts (resume memory). Returns seconds, 0 for the
 * beginning. Called for every start that has no explicit offset: play(), skip()
 * and auto-advance, so a remembered position applies to all of them.
 */
export type StartOffsetResolver = (channelId: number, item: QueueItem) => number;

/** Why a checkpoint was taken; the listener may treat "end" differently. */
export type CheckpointReason = "pause" | "stop" | "end";

/** Observes the position right before it is lost (pause, stop, end of video). */
export type CheckpointListener = (
  channelId: number,
  positionSeconds: number,
  reason: CheckpointReason
) => void;

export type SeekResult = {
  ok: boolean;
  position: number;
  error?: "seek_unsupported";
};

/**
 * Clamp a requested seek target to [0, duration].
 * A non-positive duration means "unknown length", so only the lower bound applies.
 */
export const clampSeekSeconds = (value: number, duration: number): number => {
  if (!Number.isFinite(value)) return 0;
  const upper = Number.isFinite(duration) && duration > 0 ? duration : Number.POSITIVE_INFINITY;
  return Math.min(upper, Math.max(0, value));
};

// ---- SyncController ----

export class SyncController {
  private readonly states = new Map<number, ChannelSyncState>();
  private readonly queueManager: QueueManager;
  private readonly startStream: StartStreamFn;
  private seekHandler: SeekHandler | null = null;
  private startOffsetResolver: StartOffsetResolver | null = null;
  /** Tears down the running pipeline (processes, producers, stream tile). */
  private stopHandler: ((channelId: number) => void) | null = null;
  /** Volume for channels that have not been touched yet (from plugin settings). */
  private defaultVolume: number = DEFAULT_SETTINGS.DEFAULT_VOLUME;
  /** Says whether restarting this channel's pipeline is cheap (cached download). */
  private restartCheapCheck: ((channelId: number) => boolean) | null = null;
  private readonly lastVolumeApplyAt = new Map<number, number>();
  /** A restart (seek/resync/volume) is running for this channel right now. */
  private readonly restartInFlight = new Map<number, boolean>();
  /** Last restart start per channel: a volume change right after a seek must
   * not launch a second pipeline (the seek restart already reads the volume). */
  private readonly lastRestartAt = new Map<number, number>();
  /** Pending end-of-stream events to swallow, per channel (a seek kills the old pipeline). */
  private readonly suppressedEnds = new Map<number, number>();
  /** Optional observers of pipeline progress (resume positions, UI pushes). */
  private readonly progressListeners: Array<(channelId: number, position: number) => void> = [];
  /** Optional observers of the position at pause/stop/end (position memory). */
  private readonly checkpointListeners: CheckpointListener[] = [];

  constructor(queueManager: QueueManager, startStream: StartStreamFn) {
    this.queueManager = queueManager;
    this.startStream = startStream;
  }

  /** Register the (optional) seek capability. Without it seek() reports seek_unsupported. */
  setSeekHandler(handler: SeekHandler | null): void {
    this.seekHandler = handler;
  }

  /** Register the (optional) stream teardown used when playback really ends. */
  setStopHandler(handler: ((channelId: number) => void) | null): void {
    this.stopHandler = handler;
  }

  /** Register a check for whether a restart reuses a cached download. */
  setRestartCheapCheck(check: ((channelId: number) => boolean) | null): void {
    this.restartCheapCheck = check;
  }

  /**
   * Re-apply a changed volume to the running stream.
   *
   * The gain is baked into the ffmpeg filter at start, so a live change means
   * restarting the pipeline at the current position. That is only acceptable
   * when the download is cached (instant restart); otherwise the volume applies
   * with the next video. Returns true when a restart was triggered.
   */
  applyVolumeLive(channelId: number): boolean {
    if (!this.isPlaying(channelId) || this.isPaused(channelId)) return false;
    if (!this.seekHandler || !this.restartCheapCheck?.(channelId)) return false;
    // Seek + volume back to back: the restart in flight already reads the new
    // volume, a second restart would spawn a second pipeline for a moment.
    if (this.restartInFlight.get(channelId)) return false;
    if (Date.now() - (this.lastRestartAt.get(channelId) ?? 0) < 3000) return false;
    const position = this.getPosition(channelId);
    if (position <= 1) return false;
    const now = Date.now();
    const last = this.lastVolumeApplyAt.get(channelId) ?? 0;
    if (now - last < 3000) return false;
    this.lastVolumeApplyAt.set(channelId, now);
    this.seekHandler(channelId, position);
    return true;
  }

  /** Default volume for channels without an explicit volume yet (REQ-018-C). */
  setDefaultVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    this.defaultVolume = Math.min(100, Math.max(0, volume));
  }

  /** Whether this controller can restart the pipeline at an arbitrary position. */
  canSeek(): boolean {
    return this.seekHandler !== null;
  }

  /** Register where a video starts when no explicit offset is given. */
  setStartOffsetResolver(resolver: StartOffsetResolver | null): void {
    this.startOffsetResolver = resolver;
  }

  /** Observe the position before pause/stop/end discard it. Returns the unsubscribe. */
  onCheckpoint(listener: CheckpointListener): () => void {
    this.checkpointListeners.push(listener);
    return () => {
      const index = this.checkpointListeners.indexOf(listener);
      if (index >= 0) this.checkpointListeners.splice(index, 1);
    };
  }

  /** Report the current position to the checkpoint observers; returns it. */
  checkpoint(channelId: number, reason: CheckpointReason): number {
    const position = this.getPosition(channelId);
    for (const listener of this.checkpointListeners) {
      try {
        listener(channelId, position, reason);
      } catch {
        // An observer must never break playback control.
      }
    }
    return position;
  }

  // ---- State accessors ----

  /** Check if a channel is currently playing. (REQ-003) */
  isPlaying(channelId: number): boolean {
    return this.getState(channelId).isPlaying;
  }

  /** Set the playing state for a channel. */
  setPlaying(channelId: number, playing: boolean): void {
    this.getOrCreateState(channelId).isPlaying = playing;
  }

  /** Check if a channel is paused. (REQ-013) */
  isPaused(channelId: number): boolean {
    return this.getState(channelId).isPaused;
  }

  /** Set the paused state for a channel. (REQ-013) Pausing is a checkpoint. */
  setPaused(channelId: number, paused: boolean): void {
    if (paused && !this.getState(channelId).isPaused) this.checkpoint(channelId, "pause");
    this.getOrCreateState(channelId).isPaused = paused;
  }

  /** Get the volume for a channel (0-100). (REQ-012) */
  getVolume(channelId: number): number {
    return this.getState(channelId).volume;
  }

  /** Set the volume for a channel (0-100). (REQ-012) */
  setVolume(channelId: number, volume: number): void {
    this.getOrCreateState(channelId).volume = Math.min(100, Math.max(0, volume));
  }

  /** Last known playback position in seconds (0 when unknown). */
  getPosition(channelId: number): number {
    return this.getState(channelId).position;
  }

  /** Absolute position, e.g. after a seek or from a fresh snapshot. */
  setPosition(channelId: number, seconds: number): void {
    const state = this.getOrCreateState(channelId);
    state.position = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    state.positionBase = state.position;
  }

  /** Observe progress reports (absolute position, seconds). Returns the unsubscribe. */
  onProgress(listener: (channelId: number, position: number) => void): () => void {
    this.progressListeners.push(listener);
    return () => {
      const index = this.progressListeners.indexOf(listener);
      if (index >= 0) this.progressListeners.splice(index, 1);
    };
  }

  /**
   * Progress reported by the ffmpeg pipeline, relative to the current input.
   * After a seek the input itself starts at the seek target, so the target is
   * added back to keep the absolute position monotonic.
   */
  reportProgress(channelId: number, streamedSeconds: number): void {
    if (!Number.isFinite(streamedSeconds)) return;
    const state = this.getOrCreateState(channelId);
    state.position = Math.max(0, state.positionBase + streamedSeconds);
    for (const listener of this.progressListeners) {
      try {
        listener(channelId, state.position);
      } catch {
        // An observer must never break the pipeline's progress path.
      }
    }
  }

  /** User who started playback (null when nothing runs). */
  getHostUserId(channelId: number): number | null {
    return this.getState(channelId).hostUserId;
  }

  /** Record who started playback; null clears the host. */
  setHostUserId(channelId: number, userId: number | null): void {
    this.getOrCreateState(channelId).hostUserId = userId;
  }

  // ---- Actions ----

  /**
   * Start playing the current queue item in a channel. (REQ-003)
   * Sets playing state and invokes the startStream callback at the position the
   * resume memory suggests (0 when nothing is remembered).
   */
  async play(channelId: number): Promise<void> {
    const current = this.queueManager.getCurrent(channelId);
    if (!current) {
      throw new Error("Queue is empty, nothing to play.");
    }

    const offset = this.startOffsetFor(channelId, current);
    this.setPlaying(channelId, true);
    this.setPosition(channelId, offset);
    await this.startStream(channelId, current, offset > 0 ? offset : undefined);
  }

  /**
   * Skip the current video and start the next one. (REQ-008)
   * If there's no next video, stops playback.
   */
  async skip(channelId: number): Promise<void> {
    const next = this.queueManager.skip(channelId);

    if (next) {
      const offset = this.startOffsetFor(channelId, next);
      this.setPosition(channelId, offset);
      await this.startStream(channelId, next, offset > 0 ? offset : undefined);
    } else {
      this.setPlaying(channelId, false);
      this.setHostUserId(channelId, null);
      this.stopHandler?.(channelId);
    }
  }

  /**
   * Jump to a position in the current video.
   *
   * Needs a registered seek handler (the pipeline is restarted at the target);
   * without one it returns `{ ok: false, error: "seek_unsupported" }` instead
   * of throwing, so the client can show a disabled scrubber.
   */
  seek(channelId: number, seconds: number): SeekResult {
    const current = this.queueManager.getCurrent(channelId);
    const target = clampSeekSeconds(seconds, current?.duration ?? 0);
    if (!this.seekHandler || !current) {
      return { ok: false, position: this.getPosition(channelId), error: "seek_unsupported" };
    }
    this.seekHandler(channelId, target);
    this.setPosition(channelId, target);
    return { ok: true, position: target };
  }

  /**
   * Restart the current video's pipeline at `seconds` (the seek handler's work).
   * The position is set first so progress reported by the new pipeline is
   * added to the seek target.
   */
  /**
   * Restart the current item at `seconds`. Returns false when there is no
   * current item (queue empty) — callers log that instead of claiming a resync
   * that never happened.
   */
  async restartAt(channelId: number, seconds: number): Promise<boolean> {
    const current = this.queueManager.getCurrent(channelId);
    if (!current) return false;
    // Killing the old pipeline fires its end handler; that must not advance the queue.
    this.suppressedEnds.set(channelId, (this.suppressedEnds.get(channelId) ?? 0) + 1);
    this.setPosition(channelId, seconds);
    this.lastRestartAt.set(channelId, Date.now());
    this.restartInFlight.set(channelId, true);
    try {
      await this.startStream(channelId, current, seconds);
      return true;
    } catch (err) {
      // A failed restart must not leave a suppression behind: the next real
      // end of a stream would be swallowed and auto-advance would stop.
      const pending = this.suppressedEnds.get(channelId) ?? 0;
      if (pending > 0) this.suppressedEnds.set(channelId, pending - 1);
      throw err;
    } finally {
      this.restartInFlight.delete(channelId);
    }
  }

  /**
   * Called when the current video's ffmpeg process ends. (REQ-009)
   * Auto-advances to the next video if playing and not paused.
   */
  async onVideoEnded(channelId: number): Promise<void> {
    const suppressed = this.suppressedEnds.get(channelId) ?? 0;
    if (suppressed > 0) {
      this.suppressedEnds.set(channelId, suppressed - 1);
      return;
    }

    const state = this.getState(channelId);
    if (!state.isPlaying || state.isPaused) return;

    // The video finished: remember its final position before the queue moves on.
    this.checkpoint(channelId, "end");

    const next = this.queueManager.skip(channelId);

    if (next) {
      const offset = this.startOffsetFor(channelId, next);
      this.setPosition(channelId, offset);
      await this.startStream(channelId, next, offset > 0 ? offset : undefined);
    } else {
      this.setPlaying(channelId, false);
      this.setHostUserId(channelId, null);
      // Release producers, transports and the stream tile: without this the
      // channel kept a dead stream entry until the next start.
      this.stopHandler?.(channelId);
    }
  }

  /**
   * Stop playback entirely and clear the queue. (REQ-010)
   * The position is reported to the checkpoint observers before it is reset.
   */
  stop(channelId: number): void {
    this.checkpoint(channelId, "stop");
    this.setPlaying(channelId, false);
    this.setPaused(channelId, false);
    this.setHostUserId(channelId, null);
    this.setPosition(channelId, 0);
    this.queueManager.clear(channelId);
  }

  // ---- Cleanup ----

  /** Clean up sync state for a channel. (REQ-016) */
  cleanupChannel(channelId: number): void {
    this.states.delete(channelId);
  }

  /** Clean up all channel states. (REQ-016) */
  cleanupAll(): void {
    this.states.clear();
  }

  // ---- Private helpers ----

  /** Start position for a video: the resolver's answer, clamped and never NaN. */
  private startOffsetFor(channelId: number, item: QueueItem): number {
    if (!this.startOffsetResolver) return 0;
    try {
      const seconds = this.startOffsetResolver(channelId, item);
      return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    } catch {
      return 0;
    }
  }

  private getState(channelId: number): ChannelSyncState {
    return this.states.get(channelId) ?? {
      isPlaying: false,
      isPaused: false,
      volume: this.defaultVolume,
      position: 0,
      positionBase: 0,
      hostUserId: null,
    };
  }

  private getOrCreateState(channelId: number): ChannelSyncState {
    let state = this.states.get(channelId);
    if (!state) {
      state = {
        isPlaying: false,
        isPaused: false,
        volume: this.defaultVolume,
        position: 0,
        positionBase: 0,
        hostUserId: null,
      };
      this.states.set(channelId, state);
    }
    return state;
  }
}
