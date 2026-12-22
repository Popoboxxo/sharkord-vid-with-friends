/**
 * Regression tests for the 0.5.8 playback fixes found by the E2E run:
 * - transcode encoder pinned to Baseline 3.1 (scale to 720p, 30 fps, level 3.1)
 * - viewer HLS audio map optional + audio source probed for an audio stream
 * - router profile match helper used for the copy -> transcode fallback
 */
import { describe, it, expect } from "bun:test";
import { buildVideoStreamArgs, buildVideoCopyArgs } from "../../src/stream/ffmpeg-config";
import { parseFfprobeHasAudio, buildFfprobeAudioArgs } from "../../src/stream/h264-probe";
import { routerHasH264Profile } from "../../src/services/streaming-setup";

const base = {
  inputPath: "/tmp/video.ts",
  rtpHost: "127.0.0.1",
  rtpPort: 40000,
  payloadType: 104,
  ssrc: 12345,
  bitrate: "3000k",
  realtimeReading: true,
  fullDownloadMode: false,
  debugEnabled: false,
  hlsOutputDir: "/data/vid-hls/13",
  hlsAudioSource: "https://cdn.example/audio.m4a",
  lowLatency: false,
};

describe("transcode encoder caps (Baseline 3.1)", () => {
  it("pins level 3.1, caps fps at 30 and scales to at most 1280x720 on the RTP output", () => {
    const args = buildVideoStreamArgs(base);
    const rtp = args.findIndex((a) => a.includes("rtp://"));
    expect(rtp).toBeGreaterThan(-1);
    const beforeRtp = args.slice(0, rtp);
    expect(beforeRtp).toContain("-level");
    expect(beforeRtp[beforeRtp.indexOf("-level") + 1]).toBe("3.1");
    expect(beforeRtp).toContain("-r");
    expect(beforeRtp[beforeRtp.indexOf("-r") + 1]).toBe("30");
    const vf = beforeRtp[beforeRtp.indexOf("-vf") + 1] ?? "";
    expect(vf).toContain("min(1280");
    expect(vf).toContain("min(720");
    expect(vf).toContain("force_original_aspect_ratio=decrease");
  });

  it("copy mode keeps the source bitstream untouched (no level/scale/r override)", () => {
    const args = buildVideoCopyArgs(base);
    const rtp = args.findIndex((a) => a.includes("rtp://"));
    const beforeRtp = args.slice(0, rtp);
    expect(beforeRtp).not.toContain("-level");
    expect(beforeRtp).not.toContain("-vf");
    expect(beforeRtp).not.toContain("-r");
  });

  it("HLS audio map is optional in both modes", () => {
    for (const build of [buildVideoStreamArgs, buildVideoCopyArgs]) {
      const args = build(base);
      const rtp = args.findIndex((a) => a.includes("rtp://"));
      expect(args.slice(rtp)).toContain("1:a:0?");
    }
  });
});

describe("audio presence probe for the HLS tee", () => {
  it("builds a probe for audio streams only", () => {
    const args = buildFfprobeAudioArgs("/tmp/audio.m4a");
    expect(args).toContain("-select_streams");
    expect(args[args.indexOf("-select_streams") + 1]).toBe("a");
  });

  it("treats ffprobe output as audio presence", () => {
    expect(parseFfprobeHasAudio("0\n")).toBe(true);
    expect(parseFfprobeHasAudio("")).toBe(false);
    expect(parseFfprobeHasAudio("  \n")).toBe(false);
  });
});

describe("router profile match", () => {
  it("matches only router codecs with the same profile-level-id", () => {
    const router = {
      rtpCapabilities: {
        codecs: [
          { mimeType: "video/H264", preferredPayloadType: 104, parameters: { "profile-level-id": "42e01f" } },
        ],
      },
    };
    expect(routerHasH264Profile(router, "42e01f")).toBe(true);
    expect(routerHasH264Profile(router, "640028")).toBe(false);
    expect(routerHasH264Profile(undefined, "42e01f")).toBe(false);
  });
});
