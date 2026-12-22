/**
 * Completed-download cache.
 *
 * A seek (and a live volume change) restarts the pipeline at a new position.
 * Without a cache that means a full yt-dlp download from second 0 every time.
 * Once a download has finished, the temp file is moved to a deterministic cache
 * path keyed by video + track + format, so a restart can read it directly.
 *
 * Only completed downloads are cached; a partially downloaded file stays where
 * it is and is served by the normal progressive path.
 */
import { existsSync, mkdirSync, renameSync, unlinkSync } from "fs";
import path from "path";
import { getDebugCacheDir } from "./ffmpeg-utils";

/** Keep the cache small: enough for one video (video + audio) plus one spare. */
const MAX_CACHED_FILES = 6;
const MAX_CACHE_AGE_MS = 6 * 60 * 60 * 1000;

const cacheDir = (): string => path.join(getDebugCacheDir(), "cached");

const sanitize = (value: string): string => value.replace(/[^a-zA-Z0-9_-]/g, "") || "unknown";

/** Cache key for one track of one item. */
export const downloadCacheKey = (
  streamType: "video" | "audio",
  videoId: string,
  formatId?: string
): string => `${streamType}:${sanitize(videoId)}:${formatId?.trim() || "auto"}`;

/** Deterministic path a completed download is moved to. */
export const cachedFilePath = (
  streamType: "video" | "audio",
  videoId: string,
  formatId: string | undefined,
  extension: string
): string =>
  path.join(
    cacheDir(),
    `${streamType}-${sanitize(videoId)}-${sanitize(formatId?.trim() || "auto")}.${extension}`
  );

const remembered = new Map<string, string>();

/**
 * Move a finished temp file into the cache and remember it for this process.
 * Best effort: on failure the temp file stays usable where it is.
 */
export const rememberCompletedDownload = (
  key: string,
  tempFilePath: string,
  targetPath: string
): boolean => {
  try {
    if (!existsSync(tempFilePath)) return false;
    mkdirSync(path.dirname(targetPath), { recursive: true });
    // rename() keeps the inode: a still-running ffmpeg reading the temp path
    // continues to read the same data.
    renameSync(tempFilePath, targetPath);
    remembered.set(key, targetPath);
    evictOldEntries(key);
    return true;
  } catch {
    return false;
  }
};

/** Path of a completed download for this key, or null when there is none. */
export const lookupCompletedDownload = (key: string): string | null => {
  const fromMap = remembered.get(key);
  if (fromMap && existsSync(fromMap)) return fromMap;
  if (fromMap) remembered.delete(key);
  return null;
};

export const hasCompletedDownload = (key: string): boolean => lookupCompletedDownload(key) !== null;

const evictOldEntries = (keepKey: string): void => {
  // Refresh LRU order: the just-used key goes to the end.
  const keep = remembered.get(keepKey);
  remembered.delete(keepKey);
  if (keep) remembered.set(keepKey, keep);

  while (remembered.size > MAX_CACHED_FILES) {
    const oldestKey = remembered.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    const oldestPath = remembered.get(oldestKey);
    remembered.delete(oldestKey);
    if (oldestPath) {
      try { if (existsSync(oldestPath)) unlinkSync(oldestPath); } catch { /* ignore */ }
    }
  }
};

/** Remove cached files older than the max age (called on stop / unload). */
export const sweepDownloadCache = (now = Date.now()): void => {
  const dir = cacheDir();
  if (!existsSync(dir)) return;
  try {
    for (const entry of new Bun.Glob("*").scanSync(dir)) {
      const full = path.join(dir, entry);
      try {
        const file = Bun.file(full);
        if (now - file.lastModified > MAX_CACHE_AGE_MS) {
          unlinkSync(full);
          for (const [key, value] of remembered) {
            if (value === full) remembered.delete(key);
          }
        }
      } catch { /* ignore single file */ }
    }
  } catch { /* directory unreadable */ }
};

/** Drop all cached files (plugin unload). */
export const clearDownloadCache = (): void => {
  for (const [, filePath] of remembered) {
    try { if (existsSync(filePath)) unlinkSync(filePath); } catch { /* ignore */ }
  }
  remembered.clear();
};
