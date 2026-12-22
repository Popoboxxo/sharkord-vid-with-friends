/**
 * Shared stream-related types.
 */
import type { SpawnedProcess } from "../stream/ffmpeg";

/** Minimal Transport interface (compatible with both real Mediasoup and mocks) */
export type TransportLike = {
  id: string;
  closed: boolean;
  tuple: { localPort: number };
  close: () => void;
  produce: (options: unknown) => Promise<ProducerLike>;
};

/** Minimal Producer interface */
export type ProducerLike = {
  id: string;
  kind: "audio" | "video";
  closed: boolean;
  close: () => void;
  pause?: () => void;
  resume?: () => void;
  observer: {
    on: (event: string, handler: () => void) => void;
    off: (event: string, handler: () => void) => void;
  };
};

/** Minimal Router interface */
export type RouterLike = {
  id: string;
  closed: boolean;
  close: () => void;
  createPlainTransport: (options: unknown) => Promise<TransportLike>;
  on: (event: string, handler: () => void) => void;
  off: (event: string, handler: () => void) => void;
  rtpCapabilities?: {
    codecs?: Array<{
      mimeType?: string;
      preferredPayloadType?: number;
      clockRate?: number;
      channels?: number;
      parameters?: Record<string, unknown>;
    }>;
  };
};

/** External stream handle returned by createStream */
export type StreamHandleLike = {
  streamId: number;
  remove: () => void;
  update: (options: unknown) => void;
};

/** All resources associated with an active stream in a channel */
export type ChannelStreamResources = {
  audioTransport: TransportLike;
  videoTransport: TransportLike;
  audioProducer: ProducerLike;
  videoProducer: ProducerLike;
  videoProcess: SpawnedProcess | null;
  audioProcess: SpawnedProcess | null;
  streamHandle: StreamHandleLike | null;
  router: RouterLike;
  videoTempFile?: string;
  audioTempFile?: string;
  debugEnabled?: boolean;
  /** Hooks run on cleanup (e.g. stopping per-stream timers). */
  cleanupHooks?: Array<() => void>;
};

/** Transports only (before producers are created) */
export type TransportResources = {
  audioTransport: TransportLike;
  videoTransport: TransportLike;
  audioSsrc: number;
  videoSsrc: number;
};

/** Producers only */
export type ProducerResources = {
  audioProducer: ProducerLike;
  videoProducer: ProducerLike;
  audioPayloadType: number;
  videoPayloadType: number;
};

/**
 * Which bitstream the RTP video producer will carry.
 *
 * - `copy`: ffmpeg passes the source H.264 through untouched (`-c:v copy`), so
 *   the producer has to declare the source's own profile/level.
 * - `transcode`: ffmpeg re-encodes with libx264 pinned to `-profile:v baseline`,
 *   so the producer declares Baseline 3.1.
 *
 * The declaration and the pipeline mode have to stay coupled: a mismatch makes
 * browsers drop the video track silently (srcObject attached, but
 * videoWidth/videoHeight 0 and readyState 0).
 */
export type VideoPipelineMode = "copy" | "transcode";

/** What the video producer has to declare about its bitstream. */
export type VideoCodecSource = {
  /** Source H.264 profile name as ffprobe reports it (e.g. "High"). */
  profile?: string;
  /** Source H.264 level as ffprobe reports it (e.g. 40 or "4.0"). */
  level?: string | number;
  /** Source frame width, used to derive the libx264 transcode level. */
  width?: number;
  /** Source frame height, used to derive the libx264 transcode level. */
  height?: number;
  /** Defaults to `transcode` (libx264 baseline). */
  mode?: VideoPipelineMode;
  /** True when the profile/level came from a real ffprobe run. */
  probed?: boolean;
};
