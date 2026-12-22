/**
 * H.264 profile/level mapping for the Mediasoup video producer.
 *
 * The producer declares an RTP codec parameter `profile-level-id` (RFC 6184,
 * 3 bytes as hex: profile_idc, constraint flags, level_idc). Mediasoup/WebRTC
 * clients negotiate against that declaration, so it has to match the bitstream
 * actually sent over RTP:
 *
 * - `-c copy` passthrough: the SPS comes from the source (often High 4.0 or
 *   Main 3.1), so the declaration must be derived from the real stream.
 * - libx264 transcode: the encoder is pinned to `-profile:v baseline`, so the
 *   declaration is the Baseline 3.1 id.
 *
 * Referenced by: REQ-002
 */

/** Concurrent Baseline 3.1 id used by the libx264 transcode path (42 40 1f). */
export const BASELINE_31_PROFILE_LEVEL_ID = "42e01f";

/** Fallback when the source profile/level cannot be determined: High 4.0. */
export const FALLBACK_PROFILE_LEVEL_ID = "640028";

/**
 * H.264 profile_idc by ffprobe profile name.
 *
 * ffprobe reports the profile name as text (`profile=High`); these are the
 * canonical names from libavcodec's h264 profile table, keyed lowercase.
 * `Constrained Baseline` is Baseline (66) with constraint_set1 set.
 */
const PROFILE_IDC_BY_NAME: Record<string, number> = {
  "constrained baseline": 0x42,
  "baseline": 0x42,
  "main": 0x4d,
  "extended": 0x58,
  "high": 0x64,
  "high 10": 0x6e,
  "high 4:2:2": 0x7a,
  "high 4:4:4": 0xf4,
  "high 4:4:4 predictive": 0xf4,
};

/**
 * Constraint flags byte for a profile name.
 *
 * Baseline declares `e0` (constraint_set0/1/2), the value WebRTC endpoints
 * conventionally advertise for constrained baseline; Main and High carry no
 * constraints. The flags are ignored when matching (see
 * `profileLevelIdsMatch`), so an encoder that emits `42c0..` still matches.
 */
const constraintFlagsFor = (profileName: string): number => {
  const normalized = profileName.trim().toLowerCase();
  if (normalized === "constrained baseline" || normalized === "baseline") return 0xe0;
  return 0x00;
};

/** Normalize an ffprobe level value: `40`, `"4.0"`, `4`, `"4.1"` → level_idc. */
export const normalizeLevelIdc = (level: string | number | undefined | null): number | null => {
  if (level === undefined || level === null) return null;

  if (typeof level === "number") {
    if (!Number.isFinite(level) || level <= 0) return null;
    // ffprobe already gives level_idc in decimal (40 = 4.0). A level given as
    // a float (4.0 / 4.1) is a level *name*, so scale it back to idc (x10).
    return Number.isInteger(level) && level >= 10 ? Math.round(level) : Math.round(level * 10);
  }

  const text = level.trim().toLowerCase().replace(/^level\s*/, "");
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const numeric = Number.parseFloat(text);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    return Number.isInteger(numeric) && numeric >= 10 ? Math.round(numeric) : Math.round(numeric * 10);
  }
  return null;
};

/**
 * Build the `profile-level-id` RTP parameter from an ffprobe profile name and
 * level.
 *
 * Examples: ('High', 40) → '640028', ('Baseline', 31) → '42e01f',
 * ('Constrained Baseline', 31) → '42e01f', ('Main', '4.1') → '4d0029'.
 *
 * Unknown profile names fall back to the High profile idc with the parsed
 * level (or the complete fallback id when no level parses either) so a
 * mis-declared producer never happens silently: callers log the fallback.
 */
export const profileLevelId = (
  profile: string | undefined | null,
  level: string | number | undefined | null
): string => {
  const normalizedProfile = (profile ?? "").trim().toLowerCase();
  const profileIdc = PROFILE_IDC_BY_NAME[normalizedProfile];
  const levelIdc = normalizeLevelIdc(level);
  const flags = constraintFlagsFor(normalizedProfile);

  if (profileIdc === undefined || levelIdc === null) {
    // Unknown profile or level: a half-correct declaration is as harmful as a
    // wrong one, so fall back completely and let the caller log it.
    return FALLBACK_PROFILE_LEVEL_ID;
  }

  return `${profileIdc.toString(16).padStart(2, "0")}${flags.toString(16).padStart(2, "0")}${levelIdc
    .toString(16)
    .padStart(2, "0")}`;
};

/** Parse a `profile-level-id` hex string into its three fields, or null. */
export const parseProfileLevelId = (
  value: string | undefined | null
): { profileIdc: number; constraintFlags: number; levelIdc: number } | null => {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(hex)) return null;
  return {
    profileIdc: Number.parseInt(hex.slice(0, 2), 16),
    constraintFlags: Number.parseInt(hex.slice(2, 4), 16),
    levelIdc: Number.parseInt(hex.slice(4, 6), 16),
  };
};

/**
 * True when two profile-level-ids describe the same profile and level.
 *
 * The constraint flags are deliberately ignored: a stream can advertise
 * `42c0..` (encoder output) while the router offers `42e0..` (constrained
 * baseline, same profile 66, same level) and the pair is decodable.
 */
export const profileLevelIdsMatch = (
  a: string | undefined | null,
  b: string | undefined | null
): boolean => {
  const parsedA = parseProfileLevelId(a);
  const parsedB = parseProfileLevelId(b);
  if (!parsedA || !parsedB) return false;
  return parsedA.profileIdc === parsedB.profileIdc && parsedA.levelIdc === parsedB.levelIdc;
};

/**
 * `profile-level-id` for the video producer, coupled to the pipeline mode.
 *
 * Transcode mode declares Baseline 3.1: the encoder is pinned to it (`-r 30`,
 * scale to at most 1280x720, `-level 3.1` in ffmpeg-config.ts), and the router
 * of the host offers H264 as 42e01f. Declaring a resolution-derived level
 * (1080p → 42e028) matched no router codec; the producer then fell back to the
 * router's 42e01f entry while the bitstream carried 4.0, which can make clients
 * drop the video track. Copy mode declares what the real bitstream carries.
 */
export const profileLevelIdForMode = (
  mode: "copy" | "transcode",
  source: { profile?: string; level?: string | number; width?: number; height?: number } | undefined
): string => {
  if (mode === "transcode") {
    return BASELINE_31_PROFILE_LEVEL_ID;
  }
  return profileLevelId(source?.profile, source?.level);
};

/**
 * Frame sizes per H.264 level, for libx264's baseline output.
 *
 * Ordered smallest level first and checked with `<=`. Calibrated against the
 * local ffmpeg: testsrc2 at 640x360 → level 3.0 (42c01e), 1280x720 → 3.1
 * (42c01f), 1920x1080 → 4.0 (42c028). Level 3.0's frame limit is its
 * 1620-macroblock MaxFS (720x576), so 720p lands on 3.1.
 */
const LEVEL_MAX_FRAME_PIXELS: Array<{ levelIdc: number; maxPixels: number }> = [
  { levelIdc: 30, maxPixels: 720 * 576 },    // Level 3.0: MaxFS 1620 MB
  { levelIdc: 31, maxPixels: 1280 * 720 },   // Level 3.1: 720p30
  { levelIdc: 32, maxPixels: 1280 * 1024 },  // Level 3.2
  { levelIdc: 40, maxPixels: 1920 * 1088 },  // Level 4.0: 1080p30
  { levelIdc: 42, maxPixels: 2048 * 1088 },  // Level 4.2: 1080p60 / 2048x1080
];

/**
 * Smallest H.264 level idc that fits a frame size, for libx264's baseline
 * output. Returns level 4.0 when the resolution is unknown, matching the
 * documented fallback (the measured 1080p source).
 */
export const baselineLevelIdcForResolution = (
  width: number | undefined,
  height: number | undefined
): number => {
  if (!width || !height || width <= 0 || height <= 0) return 40;
  const pixels = width * height;
  for (const { levelIdc, maxPixels } of LEVEL_MAX_FRAME_PIXELS) {
    if (pixels <= maxPixels) return levelIdc;
  }
  return 42;
};
