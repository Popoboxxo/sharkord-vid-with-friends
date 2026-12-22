/**
 * HLS playback support for the viewer stage.
 *
 * Native HLS exists only in Safari/iOS. Chromium, Chrome, Edge and Firefox have
 * no HLS demuxer: `canPlayType("application/vnd.apple.mpegurl")` answers
 * "maybe" there, but without `window.Hls` or Media Source Extensions a <video>
 * fed a playlist stays at videoWidth 0 forever. So: use hls.js (MSE) when it is
 * supported, fall back to the native element source otherwise.
 *
 * hls.js is vendored (assets/hls.light.min.js, see assets/README.md): the Bun
 * client build inlines it, there is no CDN and no runtime fetch for the player
 * code itself.
 */

import Hls from "./assets/hls.light.min.js";

/** The subset of the hls.js instance this component drives. */
export type HlsInstance = {
  attachMedia: (video: HTMLVideoElement) => void;
  loadSource: (src: string) => void;
  destroy: () => void;
  on: (event: string, listener: (event: string, data: HlsEventData) => void) => void;
};

export type HlsEventData = {
  type?: string;
  details?: string;
  fatal?: boolean;
  reason?: string;
  error?: { message?: string };
};

/** The slice of the Hls module the stage needs; injectable for tests. */
export type HlsApi = {
  isSupported: () => boolean;
  Events: { ERROR: string; MANIFEST_PARSED: string };
  create: () => HlsInstance;
};

/** Selection: which source path the stage takes. */
export type PlaybackStrategy = "hls.js" | "native" | "none";

/**
 * Decide how to play a playlist URL.
 *
 * - "hls.js": MSE is available (Chromium family, Firefox) → hls.js owns the element.
 * - "native": no hls.js support → the element plays the playlist itself (Safari/iOS).
 * - "none": nothing to play (no URL).
 *
 * `canPlayType` is deliberately not consulted: it answers "maybe" for HLS in
 * Chromium without a demuxer and "" in test DOMs, so it cannot decide. The
 * element's own error event reports a refusal honestly.
 */
export const chooseStrategy = (
  hls: Pick<HlsApi, "isSupported"> | null,
  src: string | undefined,
): PlaybackStrategy => {
  if (!src) return "none";
  if (hls?.isSupported()) return "hls.js";
  return "native";
};

/** Real hls.js behind the HlsApi shape the stage consumes. */
export const hlsApi: HlsApi = {
  isSupported: () => Hls.isSupported(),
  Events: Hls.Events,
  create: () => new Hls() as unknown as HlsInstance,
};

/** Plain-words cause for an hls.js error, from the event payload. */
export const describeHlsError = (data: HlsEventData): string => {
  const details = data.details ? String(data.details) : "";
  const kind = data.type ? String(data.type) : "";
  const fatal = data.fatal ? "fatal" : "";
  const reason = data.reason ?? data.error?.message;

  const known: Record<string, string> = {
    manifestLoadError: "Playlist nicht erreichbar",
    manifestLoadTimeOut: "Playlist antwortet nicht",
    manifestParsingError: "Playlist unlesbar",
    levelLoadError: "Segmentliste nicht erreichbar",
    fragLoadError: "Segment nicht erreichbar",
    fragParsingError: "Segment unlesbar",
    bufferAppendError: "Decoder nahm das Segment nicht an",
    bufferStalledError: "Wiedergabe hängt — kein Nachschub",
    mediaError: "Das Video-Element meldet einen Medienfehler",
  };

  const cause = known[details] ?? (details || "unbekannter Fehler");
  const parts = [cause];
  if (kind) parts.push(`(${kind})`);
  if (fatal) parts.push("[fatal]");
  if (reason) parts.push(`: ${String(reason)}`);
  return parts.join(" ");
};
