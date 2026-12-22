/**
 * Probe the video stream's H.264 profile/level with ffprobe.
 *
 * The producer's `profile-level-id` has to describe the bitstream that is
 * actually sent over RTP, and in copy mode that bitstream is whatever yt-dlp
 * downloaded. ffprobe is the only reliable way to know it, so this module
 * runs it against the downloaded temp file and parses `profile` / `level`.
 *
 * ffprobe ships next to ffmpeg in the plugin's bin/ directory; when it is
 * missing (or the probe fails) the caller falls back to the documented
 * fallback id instead of declaring a guessed profile.
 *
 * Referenced by: REQ-002
 */
import path from "path";
import { getFfmpegPath } from "./ffmpeg-utils";

export type ProbedVideoProfile = {
  profile?: string;
  level?: string | number;
  width?: number;
  height?: number;
};

/** ffprobe binary name for the platform. */
export const getFfprobeBinaryName = (): string =>
  process.platform === "win32" ? "ffprobe.exe" : "ffprobe";

/**
 * Locate ffprobe: explicit env override, the same directory as the resolved
 * ffmpeg binary, then PATH.
 */
export const getFfprobePath = (): string => {
  const envOverride = process.env["FFPROBE_PATH"];
  if (typeof envOverride === "string" && envOverride.trim().length > 0) {
    return envOverride.trim();
  }

  const ffmpegPath = getFfmpegPath();
  const sibling = path.join(path.dirname(ffmpegPath), getFfprobeBinaryName());
  if (Bun.file(sibling).size > 0) {
    return sibling;
  }

  return Bun.which(getFfprobeBinaryName()) ?? getFfprobeBinaryName();
};

/** Args for a profile/level/resolution probe of the first video stream. */
export const buildFfprobeArgs = (inputPath: string, ffprobePath = "ffprobe"): string[] => [
  ffprobePath,
  "-v", "error",
  "-select_streams", "v:0",
  "-show_entries", "stream=profile,level,width,height",
  "-of", "json",
  inputPath,
];

/**
 * Parse ffprobe JSON output (`-show_entries stream=profile,level -of json`).
 * Returns null when there is no video stream or the JSON is unusable.
 */
export const parseFfprobeProfileOutput = (stdout: string): ProbedVideoProfile | null => {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const streams = (data as Record<string, unknown>)["streams"];
  if (!Array.isArray(streams) || streams.length === 0) return null;
  const first = streams[0];
  if (!first || typeof first !== "object") return null;
  const stream = first as Record<string, unknown>;
  const profile = typeof stream["profile"] === "string" ? stream["profile"] : undefined;
  const level =
    typeof stream["level"] === "string" || typeof stream["level"] === "number"
      ? (stream["level"] as string | number)
      : undefined;
  const width = typeof stream["width"] === "number" ? stream["width"] : undefined;
  const height = typeof stream["height"] === "number" ? stream["height"] : undefined;
  if (!profile && level === undefined) return null;
  return { profile, level, width, height };
};

/**
 * Run ffprobe on `inputPath`. Never throws: a missing binary, a killed process
 * or garbage output all return null so streaming can start with the fallback
 * declaration instead of failing the whole pipeline.
 */
export const probeVideoProfile = async (
  inputPath: string,
  loggers?: { debug?: (...messages: unknown[]) => void }
): Promise<ProbedVideoProfile | null> => {
  const ffprobePath = getFfprobePath();
  const args = buildFfprobeArgs(inputPath, ffprobePath);

  try {
    const proc = Bun.spawn({
      cmd: args,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    if (exitCode !== 0) {
      loggers?.debug?.(`[ffprobe] exit ${exitCode}: ${stderr.trim().slice(0, 500)}`);
      return null;
    }

    const probed = parseFfprobeProfileOutput(stdout);
    if (!probed) {
      loggers?.debug?.(`[ffprobe] no video profile in output: ${stdout.trim().slice(0, 500)}`);
    }
    return probed;
  } catch (err) {
    loggers?.debug?.(`[ffprobe] failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
};


/** Args for an audio-stream presence probe. */
export const buildFfprobeAudioArgs = (inputPath: string, ffprobePath = "ffprobe"): string[] => [
  ffprobePath,
  "-v", "error",
  "-select_streams", "a",
  "-show_entries", "stream=index",
  "-of", "csv=p=0",
  inputPath,
];

/** True when ffprobe listed at least one audio stream. */
export const parseFfprobeHasAudio = (stdout: string): boolean => stdout.trim().length > 0;

/**
 * Whether `inputPath` carries an audio stream.
 *
 * Returns `true`/`false`, or `null` when the probe itself failed (network error,
 * timeout, missing binary) — callers must treat `null` as "do not use it".
 * Used for the viewer HLS tee, whose audio input has to be a source with an
 * audio stream; a video-only HLS variant made ffmpeg exit with 234.
 */
export const probeHasAudioStream = async (
  inputPath: string,
  loggers?: { debug?: (...messages: unknown[]) => void },
  timeoutMs = 8000
): Promise<boolean | null> => {
  const ffprobePath = getFfprobePath();
  const args = buildFfprobeAudioArgs(inputPath, ffprobePath);
  try {
    const proc = Bun.spawn({
      cmd: args,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const timer = setTimeout(() => {
      try { proc.kill(); } catch { /* already gone */ }
    }, timeoutMs);
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    clearTimeout(timer);
    if (exitCode !== 0) {
      loggers?.debug?.(`[ffprobe] audio probe exit ${exitCode}`);
      return null;
    }
    return parseFfprobeHasAudio(stdout);
  } catch (err) {
    loggers?.debug?.(`[ffprobe] audio probe failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
};
