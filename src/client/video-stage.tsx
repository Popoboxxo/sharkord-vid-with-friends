/**
 * VideoStage — the plugin's own viewer player (FULL_SCREEN).
 *
 * Why this exists: the plugin produces the stream into the voice router, but
 * the client only renders a <video> for streams it consumes itself. Measured:
 * with a live stream running, `videoElements: 0` in the voice view, so viewers
 * saw nothing. This component owns one <video> element, attaches the video
 * source it is given, and reports honestly what the element is doing.
 *
 * Where the track comes from (SDK evidence, Sharkord 0.0.33):
 * - `packages/plugin-sdk/src/index.ts:535-597` is the whole `voice` namespace a
 *   plugin gets. It is server-side mediasoup (getRouter, createWebRtcTransport,
 *   createStream, consume, ...) handing out RTP packets in the server process,
 *   never a browser MediaStreamTrack. `consume` (index.ts:569) is the closest
 *   thing, and its handle (index.ts:81-91) only has rtpParameters + onRtp.
 * - `packages/shared/src/plugins/client-sdk.ts:21-43` is what client code may
 *   read (users, channels, ownUserId, selectedChannelId, currentVoiceChannelId,
 *   ownVoiceState, ...). There is no stream, track or consumer in it, and the
 *   host's plugin store (apps/client/src/features/server/plugins/plugin-store.ts:83-97)
 *   exposes only those actions/hooks. So a plugin component CANNOT call
 *   `srcObject = mediaStreamTrack` on its own: the host owns the consumer.
 * - The host consumes the plugin's producers itself:
 *   apps/client/src/components/voice-provider/hooks/use-transports.ts:530-539
 *   consumes EXTERNAL_VIDEO, and
 *   apps/client/src/components/channel-view/voice/hooks/use-voice-refs.ts:159-164
 *   assigns that MediaStream to the host's own <video> element.
 *
 * The supported client-facing path is therefore a URL the plugin serves:
 * `ctx.http` routes (index.ts:743-785) under /plugins/<pluginId>, read with
 * `fetchPluginRoute` (client-sdk.ts:69-73). The server half of this plugin
 * writes the stream as HLS beside the RTP output and serves it there; this
 * component plays that playlist and shows what the element really does.
 */

import { useEffect, useRef, useState } from "react";
import { IconButton, StatusDot, tokens } from "../ui/kit";
import {
  chooseStrategy,
  describeHlsError,
  hlsApi,
  type HlsApi,
  type HlsEventData,
  type HlsInstance,
} from "./hls-playback";

/** How long the element may stay frameless before the UI says so. */
export const NO_IMAGE_TIMEOUT_MS = 5000;

export type StageStatus = "idle" | "connecting" | "playing" | "no-image" | "error";

export type VideoStats = {
  status: StageStatus;
  /** Frames the decoder reported (totalVideoFrames / webkitDecodedFrameCount). */
  frames: number;
  /** Last error or diagnostic, in plain words. */
  message?: string;
  /** Picture size in pixels, 0 while unknown. */
  width?: number;
  height?: number;
  /** Measured frame rate, 0 while unknown. */
  fps?: number;
  /** Seconds into the stream, 0 while unknown. */
  position?: number;
};

type VideoLike = {
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
  paused: boolean;
  play: () => Promise<void>;
  pause: () => void;
  getVideoPlaybackQuality?: () => { totalVideoFrames: number };
  webkitDecodedFrameCount?: number;
  requestFullscreen?: () => Promise<void>;
  webkitEnterFullscreen?: () => void;
};

type StageInput = {
  /** Whether a stream is live for this viewer; false means nothing to attach. */
  active: boolean;
  /** URL of the stream the server serves (HLS playlist). */
  src?: string;
  /** Host playback state, mirrored from the plugin state. */
  paused?: boolean;
  /** Only the host may resume from the overlay. */
  isHost?: boolean;
  /** Resume request from the overlay button. */
  onResume?: () => void;
  /** Called on every published change so a caller can show the same numbers. */
  onStats?: (stats: VideoStats) => void;
  /** Show the small stats line; the admin can switch it off in the settings. */
  showStats?: boolean;
  /** hls.js module; defaults to the vendored build, injectable for tests. */
  hls?: HlsApi;
};

/** Frames the element decoded so far, 0 when the browser does not report it. */
export const readFrameCount = (video: VideoLike | null): number => {
  if (!video) return 0;
  const quality = video.getVideoPlaybackQuality?.();
  if (quality && Number.isFinite(quality.totalVideoFrames)) return quality.totalVideoFrames;
  if (typeof video.webkitDecodedFrameCount === "number") return video.webkitDecodedFrameCount;
  return 0;
};

/**
 * Decide the visible state from what the element reports.
 *
 * `waitedMs` is how long the source has been attached. No width and no frames
 * after the timeout is "no-image", never "playing": a black rectangle with a
 * spinner is exactly what hides a broken pipeline.
 */
export const evaluateStage = (
  video: Pick<VideoLike, "videoWidth"> | null,
  frames: number,
  waitedMs: number,
  timeoutMs = NO_IMAGE_TIMEOUT_MS,
): Pick<VideoStats, "status" | "frames"> => {
  if (video && video.videoWidth > 0) {
    return { status: "playing", frames };
  }
  if (waitedMs >= timeoutMs) {
    return { status: "no-image", frames };
  }
  return { status: "connecting", frames };
};

/** `0:12` / `12:34` / `1:02:03` for the position, so the line stays short. */
export const formatPosition = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
};

/**
 * The corner line: "1920x1080 · 60 fps · 0:12".
 *
 * Deliberately plain text and not a debug toggle (R9): it tells a viewer what
 * they are watching, and it makes the player verifiable without devtools.
 */
export const statsLine = (stats: VideoStats): string =>
  `${stats.width ?? 0}x${stats.height ?? 0} · ${stats.fps ?? 0} fps · ${formatPosition(stats.position ?? 0)}`;

/** Plain-words text for each state, used by the overlay. */
export const statusText = (stats: VideoStats): string => {
  switch (stats.status) {
    case "playing":
      return "Wiedergabe läuft";
    case "no-image":
      return `Kein Bild — Stream läuft, aber es kommen keine Frames (Frames: ${stats.frames})${stats.message ? ` · ${stats.message}` : ""}`;
    case "error":
      return stats.message ? `Fehler: ${stats.message}` : "Fehler beim Abspielen";
    case "connecting":
      return "Verbinde…";
    default:
      return "Kein Stream in diesem Kanal.";
  }
};

/**
 * Attach `src` to the element: hls.js when MSE is available, native otherwise.
 *
 * Returns the teardown. hls.js owns the element while attached (it feeds it a
 * MediaSource), so teardown is always `destroy()` first, then the element is
 * emptied; a native source is just removed and reloaded.
 */
export const attachSource = (
  el: HTMLVideoElement,
  src: string,
  hls: HlsApi | null,
  onEvent: (event: string, data: HlsEventData) => void,
): { strategy: ReturnType<typeof chooseStrategy>; teardown: () => void } => {
  const strategy = chooseStrategy(hls, src);

  if (strategy === "hls.js" && hls) {
    const instance: HlsInstance = hls.create();
    instance.on(hls.Events.ERROR, onEvent);
    instance.on(hls.Events.MANIFEST_PARSED, onEvent);
    instance.attachMedia(el);
    instance.loadSource(src);
    return {
      strategy,
      teardown: () => {
        instance.destroy();
        el.removeAttribute("src");
        el.load();
      },
    };
  }

  if (strategy === "native") el.src = src;
  return {
    strategy,
    teardown: () => {
      el.removeAttribute("src");
      el.load();
    },
  };
};

/**
 * The <video> surface. It is always in the DOM while a stream is active, so
 * the acceptance check (videoWidth > 0 / totalVideoFrames > 0) can read it.
 */
export function VideoStage({
  active,
  src,
  paused = false,
  isHost = false,
  onResume,
  onStats,
  showStats = true,
  hls = hlsApi,
}: StageInput) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const statsRef = useRef<VideoStats>({ status: "idle", frames: 0 });
  const [stats, setStats] = useState<VideoStats>({ status: "idle", frames: 0 });
  const [locallyPaused, setLocallyPaused] = useState(false);

  const publish = (next: VideoStats) => {
    statsRef.current = next;
    setStats(next);
    onStats?.(next);
  };

  // Attach the source and sample the element until it reports a picture.
  // Keyed on [active, src]: a channel or URL change tears hls.js down and
  // builds a fresh instance for the new playlist.
  useEffect(() => {
    const video = videoRef.current as unknown as VideoLike | null;
    if (!active || !src || !video) {
      publish({ status: active ? "connecting" : "idle", frames: 0 });
      return;
    }

    const el = videoRef.current!;

    const onHlsEvent = (event: string, data: HlsEventData) => {
      if (event === hls.Events.ERROR) {
        // Non-fatal errors are recoverable (a retried segment); only a fatal
        // one stops playback, so only that one replaces the state.
        if (!data.fatal) return;
        publish({
          status: "error",
          frames: readFrameCount(video),
          message: describeHlsError(data),
        });
        return;
      }
      if (event === hls.Events.MANIFEST_PARSED) {
        publish({ status: "connecting", frames: readFrameCount(video) });
      }
    };

    const { strategy, teardown } = attachSource(el, src, hls, onHlsEvent);
    if (strategy === "none") {
      publish({
        status: "error",
        frames: 0,
        message: "Dieser Browser kann HLS weder nativ noch über hls.js abspielen",
      });
      return;
    }
    publish({ status: "connecting", frames: 0 });

    const startedAt = Date.now();
    let lastFrames = -1;
    // Frame rate is measured, not taken from metadata: only the delta over
    // time says what the decoder really delivers.
    let fpsWindowStart = 0;
    let fpsWindowFrames = 0;
    let measuredFps = 0;

    const sample = () => {
      const frames = readFrameCount(video);
      const now = Date.now();
      const next = evaluateStage(video, frames, now - startedAt);
      if (frames > 0) {
        if (fpsWindowStart === 0) {
          fpsWindowStart = now;
          fpsWindowFrames = frames;
        } else {
          const seconds = (now - fpsWindowStart) / 1000;
          if (seconds >= 1) {
            measuredFps = Math.round((frames - fpsWindowFrames) / seconds);
          }
        }
      }
      // Only republish on a change: the sampler runs 4x a second. An error
      // published by hls.js stays until the source changes.
      if (statsRef.current.status === "error") return;
      if (next.status !== statsRef.current.status || frames !== lastFrames) {
        lastFrames = frames;
        // "no image" names the path that was tried, so it is a cause and
        // not just silence after five seconds.
        const message =
          next.status === "no-image"
            ? strategy === "hls.js"
              ? "hls.js ist aktiv, aber der Decoder liefert keine Bilder"
              : "native Wiedergabe, aber der Decoder liefert keine Bilder"
            : undefined;
        const element = video as unknown as VideoLike;
        publish({
          ...next,
          message,
          width: element.videoWidth || 0,
          height: element.videoHeight || 0,
          position: Number.isFinite(element.currentTime) ? Math.round(element.currentTime * 10) / 10 : 0,
          fps: measuredFps,
        });
      }
    };

    sample();
    const timer = setInterval(sample, 250);
    return () => {
      clearInterval(timer);
      teardown();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, src]);

  const onError = () => {
    const el = videoRef.current;
    const code = el?.error?.code;
    const messages: Record<number, string> = {
      1: "Abspielen abgebrochen",
      2: "Netzwerkfehler — Stream nicht erreichbar",
      3: "Dekodierfehler — der Browser kann dieses Format nicht lesen",
      4: "Quelle nicht unterstützt oder nicht erreichbar",
    };
    publish({
      status: "error",
      frames: readFrameCount(videoRef.current as unknown as VideoLike | null),
      message: (code && messages[code]) || "unbekannter Fehler",
    });
  };

  const togglePause = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => undefined);
      setLocallyPaused(false);
    } else {
      el.pause();
      setLocallyPaused(true);
    }
  };

  const goFullscreen = () => {
    const el = videoRef.current as unknown as VideoLike | null;
    if (el?.requestFullscreen) void el.requestFullscreen().catch(() => undefined);
    else el?.webkitEnterFullscreen?.();
  };

  return (
    <div
      data-testid="video-stage"
      style={{
        position: "relative",
        width: "100%",
        aspectRatio: "16 / 9",
        borderRadius: tokens.radiusCard,
        border: `1px solid ${tokens.border}`,
        backgroundColor: "#000",
        overflow: "hidden",
        marginBottom: "10px",
      }}
    >
      <video
        ref={videoRef}
        data-testid="video-element"
        autoPlay
        playsInline
        muted={false}
        onError={onError}
        onPlaying={() => {
          const frames = readFrameCount(videoRef.current as unknown as VideoLike | null);
          publish({ status: "playing", frames });
        }}
        style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
      />

      {/* Corner line: what is being watched, in numbers. The admin can turn it
          off with the "Statuszeile im Player" setting; nothing else changes. */}
      {showStats && stats.status === "playing" && (
        <div
          data-testid="video-stats"
          style={{
            position: "absolute",
            right: "8px",
            bottom: "8px",
            padding: "2px 6px",
            borderRadius: tokens.radiusCard,
            backgroundColor: "rgba(0, 0, 0, 0.55)",
            color: "#fff",
            font: "11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace",
            pointerEvents: "none",
            opacity: 0.9,
          }}
        >
          {statsLine(stats)}
        </div>
      )}

      {/* Overlay: only while there is no picture, so it never covers the video. */}
      {stats.status !== "playing" && (
        <div
          data-testid="video-status"
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            padding: "16px",
            textAlign: "center",
            color: stats.status === "error" ? tokens.danger : tokens.textMuted,
            fontSize: tokens.fontMd,
            backgroundColor: "rgba(0,0,0,0.55)",
          }}
        >
          {stats.status === "connecting" && <StatusDot color={tokens.accent} pulse />}
          <span>{statusText(stats)}</span>
          {stats.status === "no-image" && (
            <span style={{ fontSize: tokens.fontSm, color: tokens.textFaint }}>
              Der Stream ist verbunden, der Decoder liefert aber keine Bilder.
            </span>
          )}
          {stats.status === "no-image" && stats.message && (
            <span data-testid="video-cause" style={{ fontSize: tokens.fontSm, color: tokens.textFaint }}>
              {stats.message}
            </span>
          )}
        </div>
      )}

      {/* Host resume: same rule as before, the overlay exists only while paused. */}
      <button
        type="button"
        hidden={!(paused && isHost)}
        aria-label="Play"
        onClick={() => onResume?.()}
        style={{
          position: "absolute",
          inset: 0,
          margin: "auto",
          width: "64px",
          height: "64px",
          borderRadius: "50%",
          border: "none",
          backgroundColor: tokens.accent,
          color: "#06231f",
          fontSize: "26px",
          cursor: "pointer",
        }}
      >
        ▶
      </button>

      {/* Minimal viewer controls. Host transport controls live in the panel below. */}
      {active && (
        <div
          style={{
            position: "absolute",
            right: "8px",
            bottom: "8px",
            display: "flex",
            gap: "6px",
            backgroundColor: "rgba(0,0,0,0.5)",
            borderRadius: tokens.radiusButton,
            padding: "4px",
          }}
        >
          <IconButton icon={locallyPaused ? "▶" : "⏸"} title={locallyPaused ? "Fortsetzen" : "Pause"} onClick={togglePause} />
          <IconButton icon="⛶" title="Vollbild" onClick={goFullscreen} />
        </div>
      )}
    </div>
  );
}
