/**
 * Video identity for "Weiter schauen": one stable key per video, not per
 * queue entry.
 *
 * A QueueItem id is random per add and a queue is gone after a restart, so it
 * cannot identify a video. The source the user typed can: a YouTube id when
 * the link carries one, otherwise the normalized URL or search term.
 */

const YOUTUBE_ID_PATTERNS: RegExp[] = [
  /youtube\.com\/watch\?(?:[^#]*&)?v=([\w-]+)/i,
  /youtu\.be\/([\w-]+)/i,
  /youtube\.com\/(?:shorts|embed|live)\/([\w-]+)/i,
];

/** `yt:<id>` for YouTube links, `url:<normalized>` for other links, `search:<term>`. */
export const videoKeyFor = (source: string): string => {
  const trimmed = source.trim();

  for (const pattern of YOUTUBE_ID_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match?.[1]) return `yt:${match[1]}`;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      url.hash = "";
      return `url:${url.toString().toLowerCase()}`;
    } catch {
      return `url:${trimmed.toLowerCase()}`;
    }
  }

  return `search:${trimmed.toLowerCase()}`;
};
