/**
 * Plugin-wide constants for sharkord-watch-party.
 *
 * Referenced by: REQ-002, REQ-003, REQ-018
 */

/** Unique key used to register the stream with Sharkord voice system */
export const STREAM_KEY = "vid-with-friends";

/** Default plugin settings */
export const DEFAULT_SETTINGS = {
  BITRATE_VIDEO: 3000,
  BITRATE_AUDIO: 128,
  DEFAULT_VOLUME: 75,
  SYNC_MODE: "server" as const, // "server" | "client"
} as const;

/** Audio codec configuration for Mediasoup (Opus) */
export const AUDIO_CODEC = {
  mimeType: "audio/opus" as const,
  payloadType: 111,
  clockRate: 48000,
  channels: 2,
} as const;

/** Video codec configuration for Mediasoup (H.264) */
export const VIDEO_CODEC = {
  mimeType: "video/H264" as const,
  payloadType: 96,
  clockRate: 90000,
} as const;

/**
 * H.264 RTP codec parameters shared by every video producer.
 *
 * `profile-level-id` is deliberately not part of this set: it depends on the
 * bitstream (source SPS in copy mode, Baseline 3.1 for the libx264 transcode)
 * and is derived per stream in `src/stream/h264-profile.ts`.
 */
export const VIDEO_CODEC_PARAMS = {
  "packetization-mode": 1,
  "level-asymmetry-allowed": 1,
} as const;

/** Maximum queue size per channel to prevent abuse */
export const MAX_QUEUE_SIZE = 50;

/** Maximum number of played videos retained in per-channel watch history */
export const MAX_HISTORY_SIZE = 10;

/** Plugin display name */
export const PLUGIN_NAME = "Vid With Friends";
