/**
 * StreamManager — manages Mediasoup transports, producers, and ffmpeg processes per channel.
 *
 * Handles the complete lifecycle: create transports → create producers → spawn ffmpeg → cleanup.
 *
 * Referenced by: REQ-002, REQ-003, REQ-015, REQ-016, REQ-044
 */
import type { ChannelStreamResources } from "../types/stream";
import type { WatchdogOptions } from "./stream-watchdog";
import { unlinkSync, existsSync } from "fs";
import { StreamWatchdog } from "./stream-watchdog";
import { sweepOrphanedTempFiles } from "../utils/temp-cleanup";

export * from "../types/stream";
export { StreamWatchdog } from "./stream-watchdog";

/** A temp file younger than this is assumed to belong to a running preparation. */
const ORPHAN_MIN_AGE_MS = 10 * 60 * 1000;

// ---- StreamManager ----

export class StreamManager {
  private readonly activeStreams = new Map<number, ChannelStreamResources>();
  private readonly watchdog = new StreamWatchdog();

  /** Generate a random SSRC value for RTP. (REQ-003) */
  generateSsrc(): number {
    return Math.floor(Math.random() * 1_000_000_000) + 1;
  }

  /** Check if a channel has an active stream. */
  isActive(channelId: number): boolean {
    return this.activeStreams.has(channelId);
  }

  /** Register active stream resources for a channel. (REQ-015) */
  setActive(channelId: number, resources: ChannelStreamResources): void {
    this.activeStreams.set(channelId, resources);
  }

  /** Get active stream resources for a channel. */
  getResources(channelId: number): ChannelStreamResources | undefined {
    return this.activeStreams.get(channelId);
  }

  /** Register a hook that runs when the channel's stream is torn down. */
  addCleanupHook(channelId: number, hook: () => void): void {
    const resources = this.activeStreams.get(channelId);
    if (!resources) return;
    if (!resources.cleanupHooks) resources.cleanupHooks = [];
    resources.cleanupHooks.push(hook);
  }

  /**
   * Pause active RTP stream for a channel (REQ-013).
   *
   * Pausing the producers only stops RTP forwarding: the ffmpeg pipelines would
   * keep reading at 1x and the video would jump ahead by the paused duration on
   * resume. The processes are frozen as well (SIGSTOP), so position, progress
   * and content stay where they were.
   */
  pauseChannelStream(channelId: number): boolean {
    const resources = this.activeStreams.get(channelId);
    if (!resources) return false;
    try {
      resources.audioProducer.pause?.();
      resources.videoProducer.pause?.();
    } catch { /* ignore */ }
    this.signalProcess(resources.videoProcess, "SIGSTOP");
    this.signalProcess(resources.audioProcess, "SIGSTOP");
    return true;
  }

  /** Resume paused RTP stream for a channel (REQ-013). */
  resumeChannelStream(channelId: number): boolean {
    const resources = this.activeStreams.get(channelId);
    if (!resources) return false;
    this.signalProcess(resources.videoProcess, "SIGCONT");
    this.signalProcess(resources.audioProcess, "SIGCONT");
    try {
      resources.audioProducer.resume?.();
      resources.videoProducer.resume?.();
    } catch { /* ignore */ }
    return true;
  }

  private signalProcess(process: ChannelStreamResources["videoProcess"], signal: "SIGSTOP" | "SIGCONT"): void {
    try {
      process?.process?.kill?.(signal);
    } catch { /* process may already be gone */ }
  }

  /**
   * Cleanup all resources for a channel. (REQ-016, REQ-037)
   */
  cleanup(channelId: number): void {
    this.watchdog.stop(channelId);

    const resources = this.activeStreams.get(channelId);
    if (resources) {
      for (const hook of resources.cleanupHooks ?? []) {
        try { hook(); } catch { /* */ }
      }
      resources.videoProcess?.kill();
      resources.audioProcess?.kill();

      try { resources.streamHandle?.remove(); } catch { /* */ }
      try { resources.audioProducer?.close(); } catch { /* */ }
      try { resources.videoProducer?.close(); } catch { /* */ }
      try { resources.audioTransport?.close(); } catch { /* */ }
      try { resources.videoTransport?.close(); } catch { /* */ }

      if (resources.videoTempFile && existsSync(resources.videoTempFile)) {
        try { unlinkSync(resources.videoTempFile); } catch { /* */ }
      }
      if (resources.audioTempFile && existsSync(resources.audioTempFile)) {
        try { unlinkSync(resources.audioTempFile); } catch { /* */ }
      }

      this.activeStreams.delete(channelId);
    }
  }

  /**
   * Cleanup all channels at once. (REQ-016)
   */
  cleanupAll(): void {
    for (const channelId of this.activeStreams.keys()) {
      this.cleanup(channelId);
    }
    this.sweepOrphanedTempFiles();
  }

  /**
   * Sweep orphaned temp files from crashes or previous sessions. (REQ-037)
   *
   * Files of live streams are protected and young files are left alone: a
   * download that is still in its preparation phase has no active resources
   * yet, and a stop in another channel must not delete it.
   */
  sweepOrphanedTempFiles(): void {
    const protectedPaths = new Set<string>();
    for (const resources of this.activeStreams.values()) {
      if (resources.videoTempFile) protectedPaths.add(resources.videoTempFile);
      if (resources.audioTempFile) protectedPaths.add(resources.audioTempFile);
    }
    sweepOrphanedTempFiles({ protectedPaths, minAgeMs: ORPHAN_MIN_AGE_MS });
  }

  // ---- Watchdog delegation ----

  startWatchdog(channelId: number, options: WatchdogOptions): void {
    this.watchdog.start(channelId, (id) => this.getResources(id), options);
  }

  stopWatchdog(channelId: number): void {
    this.watchdog.stop(channelId);
  }
}
