/**
 * ffmpeg configuration builders — pure functions for constructing command arguments.
 *
 * Referenced by: REQ-002, REQ-012, REQ-026, REQ-038, REQ-043
 */

import { normalizeBitrate, isHlsSubFormatId } from "./ffmpeg-utils";
import type { VideoStreamOptions, AudioStreamOptions, YtDlpDownloadOptions } from "./ffmpeg-types";

/** Build yt-dlp download command for downloading to temp file. (REQ-027-B, REQ-027-C) */
export const buildYtDlpDownloadCmd = (options: YtDlpDownloadOptions & { outputPath: string }): string[] => {
  const {
    ytDlpPath,
    ffmpegLocation,
    sourceUrl,
    youtubeUrl,
    formatId,
    streamType,
    useMpegTsOutput = false,
    cookiesPath,
    debug,
    outputPath,
  } = options;

  const cmd: string[] = [
    ytDlpPath,
    "--no-warnings",
    "--newline",
    "--no-part",
    "--no-post-overwrites",
    "--fixup", "never",
  ];

  if (debug) cmd.push("--verbose");
  if (cookiesPath) cmd.push("--cookies", cookiesPath);
  cmd.push("--ffmpeg-location", ffmpegLocation);

  if (streamType === "video" && useMpegTsOutput && !(formatId && formatId.trim() && !isHlsSubFormatId(formatId))) {
    cmd.push("--hls-use-mpegts");
  }

  if (youtubeUrl) {
    if (formatId && formatId.trim() && !isHlsSubFormatId(formatId)) {
      cmd.push("-f", formatId.trim(), "-o", outputPath, youtubeUrl);
    } else {
      const formatSel = streamType === "video"
        ? "bv[vcodec^=avc1][height<=1080]/bv[vcodec^=avc1]/bv*[vcodec^=avc1]/bv[vcodec^=vp09][height<=1080]/bv[vcodec^=vp09]/bv[vcodec^=av01][height<=1080]/bv[vcodec^=av01]/bv[height<=1080]/bv"
        : "ba[acodec=opus]/ba[acodec=aac]/ba[acodec^=mp4a]/ba/ba*/bestaudio[acodec=opus]/bestaudio[acodec=aac]/bestaudio";
      cmd.push("-f", formatSel, "-o", outputPath, youtubeUrl);
    }
  } else {
    cmd.push("-o", outputPath, sourceUrl);
  }

  return cmd;
};

/**
 * The viewer copy as its own ffmpeg output.
 *
 * Low latency on purpose: one-second segments, a four-segment window, finished
 * segments deleted immediately, and `omit_endlist` so players keep treating the
 * playlist as live. When an audio source is given, the copy carries its own
 * audio track — the video process runs with `-an`, so the player would be silent
 * otherwise (the room hears the separate audio producer).
 */
const buildHlsOutput = (dir: string | undefined, audioSource: string | undefined): string[] =>
  dir
    ? [
        ...(audioSource ? ["-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "96k"] : []),
        "-f", "hls",
        "-hls_time", "1",
        "-hls_list_size", "4",
        "-hls_flags", "delete_segments+independent_segments+omit_endlist",
        "-hls_segment_filename", `${dir}/seg-%d.ts`,
        `${dir}/index.m3u8`,
      ]
    : [];

/**
 * Build ffmpeg args for streaming video via RTP directly from a source URL. (REQ-002)
 */
export const buildVideoStreamArgs = (
  options: VideoStreamOptions & { hlsOutputDir?: string; hlsAudioSource?: string },
): string[] => {
  const {
    inputPath, rtpHost, rtpPort, payloadType, ssrc, bitrate,
    realtimeReading = true,
    fullDownloadMode = false,
    debugEnabled = false,
    startOffsetSeconds = 0,
    hlsOutputDir,
    hlsAudioSource,
  } = options;
  const bitrateNorm = normalizeBitrate(bitrate);

  const realtimeFlags = realtimeReading ? ["-re"] : [];

  // Input-side -ss (before -i) seeks the demuxer, so decoding starts at the target.
  const seekFlags = Number.isFinite(startOffsetSeconds) && startOffsetSeconds > 0
    ? ["-ss", String(startOffsetSeconds)]
    : [];

  let avSyncFlags: string[];
  if (fullDownloadMode) {
    avSyncFlags = [
      "-fps_mode", "passthrough",
      "-avoid_negative_ts", "make_zero",
    ];
  } else {
    avSyncFlags = [
      "-fps_mode", "cfr",
      "-max_muxing_queue_size", "9999",
    ];
  }

  const hlsFlags = buildHlsOutput(hlsOutputDir, hlsAudioSource);

  return [
    "-hide_banner",
    "-loglevel", "info",
    ...realtimeFlags,
    ...seekFlags,
    "-fflags", "+genpts",
    "-probesize", "30000000",
    "-analyzeduration", "30000000",
    "-i", inputPath,
    ...(hlsOutputDir && hlsAudioSource ? ["-i", hlsAudioSource] : []),
    "-an",
    ...avSyncFlags,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-tune", "zerolatency",
    "-profile:v", "baseline",
    "-pix_fmt", "yuv420p",
    "-b:v", bitrateNorm,
    "-maxrate", bitrateNorm,
    "-bufsize", "2M",
    "-g", "25",
    "-keyint_min", "25",
    "-x264-params", "nal-hrd=cbr:force-cfr=1",
    "-payload_type", String(payloadType),
    "-ssrc", String(ssrc),
    "-f", "rtp",
    `rtp://${rtpHost}:${rtpPort}?pkt_size=1200`,
    ...hlsFlags,
  ];
};

/**
 * Build ffmpeg args for forwarding video over RTP without re-encoding. (REQ-002)
 *
 * COPY MODE: the input from yt-dlp is already H.264. Re-encoding in real time
 * drops frames on limited CPUs, so this remuxes the bitstream into RTP. The
 * producer then has to declare the *source* profile/level (see
 * `src/stream/h264-profile.ts`): mediasoup forwards RTP without decoding, but
 * the browser receiving it does decode and drops a track whose declared
 * profile contradicts its SPS without any visible error.
 */
export const buildVideoCopyArgs = (
  options: VideoStreamOptions & { hlsOutputDir?: string; hlsAudioSource?: string },
): string[] => {
  const {
    inputPath, rtpHost, rtpPort, payloadType, ssrc,
    realtimeReading = true,
    startOffsetSeconds = 0,
    hlsOutputDir,
    hlsAudioSource,
  } = options;

  const realtimeFlags = realtimeReading ? ["-re"] : [];
  const seekFlags = Number.isFinite(startOffsetSeconds) && startOffsetSeconds > 0
    ? ["-ss", String(startOffsetSeconds)]
    : [];

  // Never force CFR on a copied bitstream: dropping/duplicating frames is only
  // safe for an encoder that re-timestamps. Copy mode just aligns PTS.
  const avSyncFlags = ["-fps_mode", "passthrough", "-avoid_negative_ts", "make_zero", "-max_muxing_queue_size", "9999"];

  return [
    "-hide_banner",
    "-loglevel", "info",
    ...realtimeFlags,
    ...seekFlags,
    "-fflags", "+genpts",
    "-probesize", "30000000",
    "-analyzeduration", "30000000",
    "-i", inputPath,
    ...(hlsOutputDir && hlsAudioSource ? ["-i", hlsAudioSource] : []),
    "-an",
    ...avSyncFlags,
    "-c:v", "copy",
    // Annex-B is what RTP carries; the temp file may be MP4/TS.
    "-bsf:v", "h264_mp4toannexb",
    "-payload_type", String(payloadType),
    "-ssrc", String(ssrc),
    "-f", "rtp",
    `rtp://${rtpHost}:${rtpPort}?pkt_size=1200`,
    ...buildHlsOutput(hlsOutputDir, hlsAudioSource),
  ];
};

/**
 * Build ffmpeg args for streaming audio via RTP directly from a source URL. (REQ-002, REQ-012)
 */
export const buildAudioStreamArgs = (options: AudioStreamOptions): string[] => {
  const {
    inputPath, rtpHost, rtpPort, payloadType, ssrc, bitrate, volume, syncDelayMs = 0,
    realtimeReading = true,
    fullDownloadMode = false,
    startOffsetSeconds = 0,
  } = options;
  const bitrateNorm = normalizeBitrate(bitrate);

  // Input-side -ss (before -i) seeks the demuxer, so decoding starts at the target.
  const seekFlags = Number.isFinite(startOffsetSeconds) && startOffsetSeconds > 0
    ? ["-ss", String(startOffsetSeconds)]
    : [];

  const filterGraph: string[] = [];
  if (volume !== 1) filterGraph.push(`volume=${volume}`);

  const normalizedSyncDelayMs = Math.max(0, Math.min(2000, Math.floor(syncDelayMs)));
  if (normalizedSyncDelayMs > 0) {
    filterGraph.push(`adelay=${normalizedSyncDelayMs}|${normalizedSyncDelayMs}`);
  }

  const audioFilterArgs = filterGraph.length > 0 ? ["-af", filterGraph.join(",")] : [];
  const realtimeFlags = realtimeReading ? ["-re"] : [];

  const avSyncFlags: string[] = fullDownloadMode
    ? [
        "-async", "1",
        "-avoid_negative_ts", "make_zero",
      ]
    : [
        "-async", "1",
      ];

  return [
    "-hide_banner",
    "-loglevel", "info",
    ...realtimeFlags,
    ...seekFlags,
    "-fflags", "+genpts",
    "-probesize", "30000000",
    "-analyzeduration", "30000000",
    "-i", inputPath,
    "-vn",
    ...avSyncFlags,
    ...audioFilterArgs,
    "-c:a", "libopus",
    "-ar", "48000",
    "-ac", "2",
    "-b:a", bitrateNorm,
    "-vbr", "off",
    "-frame_duration", "20",
    "-application", "audio",
    "-payload_type", String(payloadType),
    "-ssrc", String(ssrc),
    "-f", "rtp",
    `rtp://${rtpHost}:${rtpPort}?pkt_size=1200`,
  ];
};
