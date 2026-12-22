/**
 * Temp file cleanup utility.
 */
import { existsSync, readdirSync, statSync, unlinkSync } from "fs";
import path from "path";

export type SweepOptions = {
  /** Files that belong to a live stream and must never be deleted. */
  protectedPaths?: Set<string>;
  /** Only delete files older than this (0 = any age). */
  minAgeMs?: number;
  now?: number;
};

export const sweepOrphanedTempFiles = (options: SweepOptions = {}): void => {
  const homeDir = process.env.HOME ?? process.env.USERPROFILE ?? process.cwd();
  const cacheDir = path.join(homeDir, ".config", "sharkord", "vid-with-friends-cache");

  if (!existsSync(cacheDir)) return;

  const { protectedPaths, minAgeMs = 0 } = options;
  const now = options.now ?? Date.now();

  let files: string[];
  try {
    files = readdirSync(cacheDir);
  } catch {
    return;
  }

  for (const file of files) {
    if (!file.startsWith("temp-")) continue;
    const filePath = path.join(cacheDir, file);
    // A stream that is still downloading or playing owns its temp file — a
    // stop in another channel must not pull it away.
    if (protectedPaths?.has(filePath)) continue;
    if (minAgeMs > 0) {
      try {
        if (now - statSync(filePath).mtimeMs < minAgeMs) continue;
      } catch {
        continue;
      }
    }
    try {
      unlinkSync(filePath);
    } catch {
      // Ignore — file may be locked by a still-running process
    }
  }
};
