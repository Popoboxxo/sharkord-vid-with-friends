/**
 * Shared playback entry for the co-watching use cases: resolve a video, put it
 * in the queue, start it when the channel is idle.
 *
 * `resolve` is injected (default: the real yt-dlp resolver), so the schedules
 * and votes can be tested without a binary or a voice runtime.
 */

import type { QueueItem, ResolvedVideo } from "../queue/types";
import { isYouTubeUrl, resolveVideo } from "../stream/yt-dlp";
import type { QueueManager } from "../queue/queue-manager";
import type { SyncController } from "../sync/sync-controller";

export type PlaybackLoggers = {
  log: (...messages: unknown[]) => void;
  debug: (...messages: unknown[]) => void;
  error: (...messages: unknown[]) => void;
};

export type ResolveFn = (sourceUrl: string, loggers: PlaybackLoggers) => Promise<ResolvedVideo>;

export type PlaybackDeps = {
  queueManager: QueueManager;
  syncController: SyncController;
  resolve: ResolveFn;
  loggers: PlaybackLoggers;
};

/** Plain search terms become a yt-dlp search, links stay as typed. */
export const sourceUrlFor = (query: string): string => {
  const trimmed = query.trim();
  return isYouTubeUrl(trimmed) || /^https?:\/\//.test(trimmed) ? trimmed : `ytsearch:${trimmed}`;
};

export const toQueueItem = (
  query: string,
  resolved: ResolvedVideo,
  addedBy: number
): QueueItem => ({
  id: crypto.randomUUID(),
  query,
  title: resolved.title,
  youtubeUrl: resolved.youtubeUrl,
  streamUrl: resolved.streamUrl,
  audioUrl: resolved.audioUrl || resolved.streamUrl,
  videoFormatId: resolved.videoFormatId,
  audioFormatId: resolved.audioFormatId,
  duration: resolved.duration,
  thumbnail: resolved.thumbnail,
  addedBy,
  addedAt: Date.now(),
});

/**
 * Resolve `query` and append it to the channel queue.
 * Returns the item, or null when resolution failed (already logged).
 */
export const enqueueVideo = async (
  deps: PlaybackDeps,
  channelId: number,
  userId: number,
  query: string
): Promise<QueueItem | null> => {
  try {
    const resolved = await deps.resolve(sourceUrlFor(query), deps.loggers);
    if (!resolved.streamUrl) {
      deps.loggers.error(`[cowatch] No stream URL found for: ${query}`);
      return null;
    }
    const item = toQueueItem(query, resolved, userId);
    deps.queueManager.add(channelId, item);
    return item;
  } catch (err) {
    deps.loggers.error(`[cowatch] Failed to resolve video:`, err);
    return null;
  }
};

/**
 * Start the queue head when the channel is idle. Never restarts a running
 * stream; returns whether playback was started.
 */
export const startIfIdle = async (
  deps: PlaybackDeps,
  channelId: number,
  hostUserId: number
): Promise<boolean> => {
  if (deps.syncController.isPlaying(channelId)) return false;
  if (!deps.queueManager.getCurrent(channelId)) return false;

  deps.syncController.setHostUserId(channelId, hostUserId);
  try {
    await deps.syncController.play(channelId);
    return true;
  } catch (err) {
    // play() marks the channel playing before the start; a failed start has
    // to clear that again or callers believe the video is running.
    deps.syncController.setPlaying(channelId, false);
    deps.loggers.error(`[cowatch] Failed to start stream:`, err);
    return false;
  }
};

export const defaultResolve: ResolveFn = (sourceUrl, loggers) => resolveVideo(sourceUrl, loggers);
