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
 * audio track: the RTP output stays video-only (the room hears the separate
 * audio producer), so the viewer player would be silent otherwise.
 *
 * Every output needs its own `-map`. Without one ffmpeg falls back to its
 * default stream selection *per output*, which picked the audio for the RTP
 * muxer as soon as a second audio input existed ("Only one stream supported in
 * the RTP muxer") and then silently left both tracks out of the segments. The
 * RTP output therefore maps `0:v:0` explicitly, and `-an` is not needed at all.
 *
 * Everything after an output URL only applies to that file, so this output
 * needs its own video codec options: in copy mode `-c:v copy` from the RTP
 * output does not carry over and the HLS output would silently re-encode with
 * the default encoder.
 */
export type HlsOutputOptions = {
  dir: string | undefined;
  audioSource: string | undefined;
  /** `copy` passes the source bitstream through, `transcode` re-encodes it. */
  videoCodec: "copy" | "encode";
  /** Transcode only: force a 1 s keyframe grid. Copy mode cannot cut finer than the source GOP. */
  lowLatency?: boolean;
};

const buildHlsOutput = ({ dir, audioSource, videoCodec, lowLatency = false }: HlsOutputOptions): string[] => {
  if (!dir) return [];

  const videoArgs = videoCodec === "copy"
    ? ["-c:v", "copy"]
    // Same encoder settings as the RTP output, repeated because options do not
    // carry over to a second output.
    : [
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-tune", "zerolatency",
        "-profile:v", "baseline",
        "-pix_fmt", "yuv420p",
    // 1080p60 mit libx264 veryfast schafft die Echtzeit nicht zuverlässig; das
    // Video fiel hinter das Audio zurück (Drift wuchs auf 52 s). 30 fps halbiert
    // die Encoder-Last und hält den Stream im Takt.
    "-r", "30",
      ];

  // lowLatency forces a keyframe every second, so -hls_time 1 is actually
  // honoured. Without it the encoder's own GOP wins (x264: 250 frames, ~10 s at
  // 25 fps). In copy mode segments can only end on a source keyframe anyway, so
  // the setting does nothing there.
  const keyframeArgs = lowLatency && videoCodec === "encode" ? ["-g", "25", "-keyint_min", "25"] : [];

  return [
    // `1:a:0?` is optional: an audio source without an audio stream (e.g. a
    // video-only HLS variant used as audio source) must not fail the whole
    // ffmpeg command — the RTP audio track comes from its own process.
    ...(audioSource ? ["-map", "0:v:0", "-map", "1:a:0?", "-c:a", "aac", "-b:a", "96k"] : ["-map", "0:v:0"]),
    ...videoArgs,
    ...keyframeArgs,
    "-f", "hls",
    "-hls_time", "1",
    "-hls_list_size", "4",
    "-hls_flags", "delete_segments+independent_segments+omit_endlist",
    "-hls_segment_filename", `${dir}/seg-%d.ts`,
    `${dir}/index.m3u8`,
  ];
};

/** The RTP output is video-only; its map keeps the audio out of the RTP muxer. */
const videoOnlyMap = (): string[] => ["-map", "0:v:0"];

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
    lowLatency = false,
  } = options;
  const bitrateNorm = normalizeBitrate(bitrate);

  // `-re` allein erlaubt ffmpeg ein Aufholen (im Log: "rate 1.050"), dadurch
  // läuft Video schneller als Echtzeit und der Versatz zum Audio wächst
  // kontinuierlich (3,4 → 8,4 s in 90 s). Catch-up auf 1.0 verbietet das.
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

  const hlsFlags = buildHlsOutput({ dir: hlsOutputDir, audioSource: hlsAudioSource, videoCodec: "encode", lowLatency });

  return [
    "-hide_banner",
    "-loglevel", "info",
    ...realtimeFlags,
    ...seekFlags,
    // The input is a temp file yt-dlp may still be appending to: tolerate a
    // truncated tail instead of failing (in this static build: crashing) on an
    // incomplete NAL unit.
    "-fflags", "+genpts+discardcorrupt",
    "-err_detect", "ignore_err",
    "-probesize", "30000000",
    "-analyzeduration", "30000000",
    "-i", inputPath,
    ...(hlsOutputDir && hlsAudioSource ? ["-i", hlsAudioSource] : []),
    ...avSyncFlags,
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-tune", "zerolatency",
    "-profile:v", "baseline",
    // The declaration (h264-profile.ts) is fixed to Baseline 3.1 and the router
    // offers 42e01f. Level 3.1 allows at most 1280x720 at 30 fps, so the RTP
    // output is scaled down and capped to that - a 1080p60 source would
    // otherwise be encoded at level 4.x while the producer says 3.1.
    "-level", "3.1",
    "-pix_fmt", "yuv420p",
    "-vf", "scale=w=min(1280\\,iw):h=min(720\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2",
    "-r", "30",
    "-b:v", bitrateNorm,
    "-maxrate", bitrateNorm,
    "-bufsize", "2M",
    "-g", "25",
    "-keyint_min", "25",
    "-x264-params", "nal-hrd=cbr:force-cfr=1",
    ...videoOnlyMap(),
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
    lowLatency = false,
  } = options;

  // `-re` allein erlaubt ffmpeg ein Aufholen (im Log: "rate 1.050"), dadurch
  // läuft Video schneller als Echtzeit und der Versatz zum Audio wächst
  // kontinuierlich (3,4 → 8,4 s in 90 s). Catch-up auf 1.0 verbietet das.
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
    // The input is a temp file yt-dlp may still be appending to: tolerate a
    // truncated tail instead of failing (in this static build: crashing) on an
    // incomplete NAL unit.
    "-fflags", "+genpts+discardcorrupt",
    "-err_detect", "ignore_err",
    "-probesize", "30000000",
    "-analyzeduration", "30000000",
    "-i", inputPath,
    ...(hlsOutputDir && hlsAudioSource ? ["-i", hlsAudioSource] : []),
    ...avSyncFlags,
    "-c:v", "copy",
    // Annex-B is what RTP carries; the temp file may be MP4/TS.
    "-bsf:v", "h264_mp4toannexb",
    ...videoOnlyMap(),
    "-payload_type", String(payloadType),
    "-ssrc", String(ssrc),
    "-f", "rtp",
    `rtp://${rtpHost}:${rtpPort}?pkt_size=1200`,
    ...buildHlsOutput({ dir: hlsOutputDir, audioSource: hlsAudioSource, videoCodec: "copy", lowLatency }),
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
  // `-re` allein erlaubt ffmpeg ein Aufholen (im Log: "rate 1.050"), dadurch
  // läuft Video schneller als Echtzeit und der Versatz zum Audio wächst
  // kontinuierlich (3,4 → 8,4 s in 90 s). Catch-up auf 1.0 verbietet das.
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
    // The input is a temp file yt-dlp may still be appending to: tolerate a
    // truncated tail instead of failing (in this static build: crashing) on an
    // incomplete NAL unit.
    "-fflags", "+genpts+discardcorrupt",
    "-err_detect", "ignore_err",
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
