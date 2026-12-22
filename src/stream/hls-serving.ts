/**
 * The channel's stream as files the client can play: HLS playlist + segments.
 *
 * Why HLS: the client <video> can only be fed a URL or a MediaStream. The SDK
 * hands plugins neither a MediaStream nor a WebRTC consumer on the client side
 * (see video-stage.tsx for the evidence), but `ctx.http` routes are the
 * documented client-facing channel (packages/plugin-sdk/src/index.ts:743-785).
 * ffmpeg already writes the stream for this channel, so it writes HLS too and
 * this route serves it with byte ranges.
 *
 * Layout under the plugin's data dir:
 *   vid-hls/<channelId>/index.m3u8
 *   vid-hls/<channelId>/seg-<n>.ts
 */

import { createReadStream, existsSync, readdirSync, statSync } from "fs";
import { mkdirSync, writeFileSync } from "fs";
import type { IncomingMessage, ServerResponse } from "http";
import { join } from "path";

export type HlsEntry = {
  /** Channel the segments belong to. */
  channelId: number;
  /** Directory holding index.m3u8 + segments. */
  dir: string;
  /** Set when the pipeline for this channel stopped; the files may stay. */
  ended?: boolean;
};

const entries = new Map<number, HlsEntry>();

const CONTENT_TYPES: Record<string, string> = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".m4s": "video/iso.segment",
  ".mp4": "video/mp4",
};

/** Register (or replace) a channel's HLS directory and return it. */
export const openHlsDir = (baseDir: string, channelId: number): HlsEntry => {
  const dir = join(baseDir, "vid-hls", String(channelId));
  mkdirSync(dir, { recursive: true });

  const entry: HlsEntry = { channelId, dir };
  entries.set(channelId, entry);
  return entry;
};

export const getHlsEntry = (channelId: number): HlsEntry | undefined => entries.get(channelId);

/** Mark the pipeline as finished; the playlist stays servable until removed. */
export const markHlsEnded = (channelId: number): void => {
  const entry = entries.get(channelId);
  if (entry) entry.ended = true;
};

export const closeHlsDir = (channelId: number): void => {
  entries.delete(channelId);
};

export const clearHlsDirs = (): void => {
  entries.clear();
};

/**
 * Write a minimal VOD playlist for the segments present, newest last.
 *
 * ffmpeg writes its own index.m3u8 in normal operation; this is the fallback
 * for a directory that has segments but no playlist (crash before the first
 * playlist flush), so a viewer still gets a picture.
 */
export const writeFallbackPlaylist = (entry: HlsEntry): boolean => {
  const playlist = join(entry.dir, "index.m3u8");
  if (existsSync(playlist)) return true;

  let segments: string[];
  try {
    segments = readdirSync(entry.dir)
      .filter((name) => name.endsWith(".ts"))
      .sort();
  } catch {
    return false;
  }
  if (segments.length === 0) return false;

  const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:4", "#EXT-X-MEDIA-SEQUENCE:0"];
  for (const segment of segments) lines.push("#EXTINF:4.0,", segment);
  lines.push("#EXT-X-ENDLIST");

  writeFileSync(playlist, lines.join("\n") + "\n");
  return true;
};

const parseRange = (header: string | undefined, size: number): { start: number; end: number } | null => {
  if (!header) return null;
  const match = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || size === 0) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart) {
    if (!rawEnd) return null;
    const suffix = parseInt(rawEnd, 10);
    if (suffix === 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = parseInt(rawStart, 10);
  if (start >= size) return null;
  const end = rawEnd ? Math.min(parseInt(rawEnd, 10), size - 1) : size - 1;
  if (end < start) return null;
  return { start, end };
};

/**
 * Serve `/stream/<channelId>/<file>` from the channel's HLS directory.
 *
 * Byte ranges are supported because the browser asks for them on media, and a
 * playlist is never cached: it changes every segment.
 */
export const serveHlsFile = async (
  req: IncomingMessage,
  res: ServerResponse,
  entry: HlsEntry,
  file: string
): Promise<void> => {
  // Only plain names inside the entry's own directory.
  if (!file || file.includes("/") || file.includes("\\") || file.startsWith(".")) {
    res.writeHead(400, { "Content-Type": "text/plain" });
    res.end("bad file name");
    return;
  }

  const filePath = join(entry.dir, file);
  let stats;
  try {
    stats = statSync(filePath);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end("not found");
    return;
  }
  if (!stats.isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
    return;
  }

  const ext = file.slice(file.lastIndexOf("."));
  const contentType = CONTENT_TYPES[ext] ?? "application/octet-stream";
  const isPlaylist = ext === ".m3u8";
  const range = parseRange(req.headers.range, stats.size);

  const headers: Record<string, string | number> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    // A playlist changes every segment; segments never change once written.
    "Cache-Control": isPlaylist ? "no-store" : "public, max-age=31536000, immutable",
    "Access-Control-Allow-Origin": "*",
  };

  if (range) {
    headers["Content-Range"] = `bytes ${range.start}-${range.end}/${stats.size}`;
    headers["Content-Length"] = range.end - range.start + 1;
    res.writeHead(206, headers);
    createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
    return;
  }

  headers["Content-Length"] = stats.size;
  res.writeHead(200, headers);
  createReadStream(filePath).pipe(res);
};
