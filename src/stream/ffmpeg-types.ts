/**
 * ffmpeg wrapper types.
 *
 * Referenced by: REQ-002, REQ-003, REQ-012, REQ-043, REQ-044
 */

// Bun has global Timer type from timers
type BunTimer = ReturnType<typeof setTimeout>;

export type VideoStreamOptions = {
  inputPath: string;
  rtpHost: string;
  rtpPort: number;
  payloadType: number;
  ssrc: number;
  bitrate: string;
  realtimeReading?: boolean;
  fullDownloadMode?: boolean;
  debugEnabled?: boolean;
  /** Seek: start reading the input at this many seconds (input-side -ss). */
  startOffsetSeconds?: number;
  /**
   * Video pipeline: `copy` forwards the source H.264, `transcode` re-encodes
   * with libx264 baseline. Defaults to `transcode`.
   */
  videoPipelineMode?: "copy" | "transcode";
  /**
   * Force a 1 s keyframe grid in the viewer HLS output (transcode only). Copy
   * mode cannot cut below the source GOP, so it ignores this.
   */
  lowLatency?: boolean;
};

export type AudioStreamOptions = {
  inputPath: string;
  rtpHost: string;
  rtpPort: number;
  payloadType: number;
  ssrc: number;
  bitrate: string;
  volume: number;
  syncDelayMs?: number;
  realtimeReading?: boolean;
  fullDownloadMode?: boolean;
  debugEnabled?: boolean;
  /** Seek: start reading the input at this many seconds (input-side -ss). */
  startOffsetSeconds?: number;
};

export type FfmpegLoggers = {
  log: (...messages: unknown[]) => void;
  error: (...messages: unknown[]) => void;
  debug: (...messages: unknown[]) => void;
};

export type SpawnedProcess = {
  process: ReturnType<typeof Bun.spawn>;
  kill: () => void;
  tempFilePath?: string;
  /** REQ-043-A: Returns the latest PTS (presentation timestamp) parsed from ffmpeg stderr in seconds. */
  getLastPtsSeconds: () => number;
};

export type YtDlpDownloadOptions = {
  ytDlpPath: string;
  ffmpegLocation: string;
  sourceUrl: string;
  youtubeUrl?: string;
  formatId?: string;
  streamType: "video" | "audio";
  useMpegTsOutput?: boolean;
  cookiesPath?: string;
  debug: boolean;
};

export type DebugCacheFileOptions = {
  streamType: "video" | "audio";
  videoId: string;
  now: number;
};

export type SpawnFfmpegOptions = {
  streamType: "video" | "audio";
  sourceUrl: string;
  youtubeUrl?: string;
  formatId?: string;
  rtpHost: string;
  rtpPort: number;
  payloadType: number;
  ssrc: number;
  bitrate: string;
  volume?: number;
  syncDelayMs?: number;
  debugEnabled?: boolean;
  waitForDownloadComplete?: boolean;
  expectedDurationSeconds?: number;
  waitForSyncStartSignal?: Promise<void>;
  notifyReadyForSyncStart?: () => void;
  onProgressTimeSeconds?: (seconds: number) => void;
  /** Seek: start reading the downloaded input at this many seconds. */
  startOffsetSeconds?: number;
  /** Video pipeline: `copy` forwards the source H.264, `transcode` re-encodes. */
  videoPipelineMode?: "copy" | "transcode";
  /**
   * Extra directory the video is written to as HLS beside the RTP output, so
   * the plugin's own viewer can serve it. The RTP output is what the voice
   * channel hears; this is only a copy for playback in the plugin UI.
   */
  hlsOutputDir?: string;
  /**
   * Audio source for the HLS copy only. The video process runs with `-an`
   * (the room's audio comes from the separate audio producer), so the viewer
   * player would be silent without its own audio input.
   */
  hlsAudioSource?: string;
  /**
   * Force a 1 s keyframe grid in the viewer HLS output (transcode only). Copy
   * mode cannot cut below the source GOP and ignores it.
   */
  lowLatency?: boolean;
  /** Aborts download wait / sync-start wait and kills yt-dlp. */
  signal?: AbortSignal;
  /**
   * Reuse another track's download instead of downloading again: promise of
   * the shared input file path (e.g. the video temp file for direct-HLS items
   * whose audio URL equals the video URL).
   */
  sharedInputFrom?: Promise<string | undefined>;
  /** Completion promise (exit code) of that shared download. */
  sharedDownloadDone?: Promise<number | null>;
  /** Receives this track's temp file path right before the download starts. */
  onTempFile?: (path: string) => void;
  /** Receives the download completion promise (exit code) of this track. */
  onDownloadDone?: (done: Promise<number | null>) => void;
  loggers: FfmpegLoggers;
  onPhaseChange?: (phase: "DOWNLOADING" | "BUFFERING" | "STREAMING") => void;
  /** Called when the ffmpeg process exits; receives its exit code. */
  onEnd?: (exitCode?: number | null) => void;
};

export type SpawnFfmpegForHLSOptions = {
  videoUrl: string;
  audioUrl: string;
  outputDir: string;
  playlistName?: string;
  segmentDuration?: number;
  segmentCount?: number;
  videoBitrate: string;
  audioBitrate: string;
  volume?: number;
  waitForDownloadComplete?: boolean;
  loggers: FfmpegLoggers;
  onEnd?: () => void;
};

export type TempExtension = "mp4" | "m4a" | "webm" | "ts";
