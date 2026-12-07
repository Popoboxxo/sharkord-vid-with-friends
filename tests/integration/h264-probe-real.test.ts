/**
 * Integration test for the ffprobe profile probe against REAL generated files.
 *
 * The unit tests cover parsing; this one runs the actual ffprobe binary on
 * files encoded here with known profiles, so the (profile, level) strings the
 * mapping consumes are verified as ffprobe really emits them.
 *
 * Skipped only when the local ffmpeg/ffprobe toolchain is unavailable.
 *
 * Referenced by: REQ-002
 */
import { describe, it, expect, beforeAll } from "bun:test";
import { mkdtempSync, existsSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { probeVideoProfile } from "../../src/stream/h264-probe";
import { profileLevelId, parseProfileLevelId } from "../../src/stream/h264-profile";

const ffmpegAvailable = Boolean(Bun.which("ffmpeg") && Bun.which("ffprobe"));

const encode = async (outPath: string, profile: string): Promise<void> => {
  const proc = Bun.spawn({
    cmd: [
      "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25",
      "-t", "1",
      "-c:v", "libx264", "-preset", "veryfast", "-profile:v", profile,
      "-pix_fmt", "yuv420p",
      outPath,
    ],
    stdout: "ignore",
    stderr: "pipe",
    stdin: "ignore",
  });
  const stderr = await new Response(proc.stderr).text();
  const code = await proc.exited;
  if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${stderr}`);
};

describe("h264-probe against real ffprobe", () => {
  let dir: string;
  let highPath: string;
  let baselinePath: string;

  beforeAll(async () => {
    if (!ffmpegAvailable) return;
    dir = mkdtempSync(path.join(tmpdir(), "h264-probe-"));
    highPath = path.join(dir, "high.mp4");
    baselinePath = path.join(dir, "baseline.mp4");
    await encode(highPath, "high");
    await encode(baselinePath, "baseline");
  });

  it("[REQ-002] probes a real High stream and maps it consistently", async () => {
    if (!ffmpegAvailable) return;
    expect(existsSync(highPath)).toBe(true);

    const probed = await probeVideoProfile(highPath);

    expect(probed?.profile?.toLowerCase()).toStartWith("high");
    expect(typeof probed?.level).toBe("number");
    const mapped = profileLevelId(probed?.profile, probed?.level);
    // Profile High is 0x64 and the level byte must be ffprobe's level_idc:
    // the mapping is derived from the real stream, not hardcoded.
    expect(mapped.slice(0, 2)).toBe("64");
    expect(parseProfileLevelId(mapped)?.levelIdc).toBe(Number(probed?.level));
    // The documented example from the measured production source:
    expect(profileLevelId(probed?.profile, 40)).toBe("640028");
  });

  it("[REQ-002] probes a real Baseline stream and maps it consistently", async () => {
    if (!ffmpegAvailable) return;
    expect(existsSync(baselinePath)).toBe(true);

    const probed = await probeVideoProfile(baselinePath);

    expect(probed?.profile?.toLowerCase()).toContain("baseline");
    expect(typeof probed?.level).toBe("number");
    const mapped = profileLevelId(probed?.profile, probed?.level);
    // Profile Baseline is 0x42, constraint flags e0 (constrained baseline),
    // and the level byte is ffprobe's level_idc.
    expect(mapped.slice(0, 2)).toBe("42");
    expect(mapped.slice(2, 4)).toBe("e0");
    expect(parseProfileLevelId(mapped)?.levelIdc).toBe(Number(probed?.level));
    // The transcode target (Baseline 3.1) is the level-31 variant:
    expect(profileLevelId(probed?.profile, 31)).toBe("42e01f");
  });

  it("[REQ-002] returns null for a missing file instead of throwing", async () => {
    const probed = await probeVideoProfile("/nonexistent/video.ts");
    expect(probed).toBeNull();
  });
});
