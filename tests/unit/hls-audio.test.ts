/**
 * Viewer HLS output: per-output stream mapping and the lowLatency switch.
 *
 * Measured (ffmpeg n9.0.1, 2026-12): stream options do not carry over between
 * outputs of one ffmpeg call. Without an explicit `-map` per output, ffmpeg's
 * default stream selection runs per output, which fed the audio into the RTP
 * muxer ("Only one stream supported in the RTP muxer", exit 234) as soon as a
 * second audio input existed; with `-an` after the inputs, the mapped audio of
 * the HLS output was dropped again (video-only .ts segments).
 */
import { describe, it, expect } from "bun:test";
import { buildVideoStreamArgs, buildVideoCopyArgs } from "../../src/stream/ffmpeg-config";

const base = {
  inputPath: "/tmp/v.mp4",
  rtpHost: "127.0.0.1",
  rtpPort: 40000,
  payloadType: 96,
  ssrc: 123,
  bitrate: "3000k",
  hlsOutputDir: "/data/vid-hls/13",
  hlsAudioSource: "https://example.invalid/audio.m4a",
};

/** Everything after the RTP URL belongs to the HLS output (the URL is one arg). */
const hlsPart = (args: string[]): string[] => {
  const rtp = args.findIndex((a) => a.includes("rtp://"));
  return args.slice(rtp + 1);
};

const rtpPart = (args: string[]): string[] => {
  const rtp = args.findIndex((a) => a.includes("rtp://"));
  return args.slice(0, rtp);
};

describe("viewer HLS: stream mapping", () => {
  for (const [name, build] of [
    ["transcode", buildVideoStreamArgs],
    ["copy", buildVideoCopyArgs],
  ] as const) {
    it(`${name}: the RTP output maps video only`, () => {
      const rtp = rtpPart(build(base));
      expect(rtp).toContain("-map");
      expect(rtp).toContain("0:v:0");
      expect(rtp).not.toContain("1:a:0");
      // No global -an: it would also mute the viewer output.
      expect(build(base)).not.toContain("-an");
    });

    it(`${name}: the HLS output maps video and the audio input`, () => {
      const hls = hlsPart(build(base));
      expect(hls[0]).toBe("-map");
      expect(hls[1]).toBe("0:v:0");
      expect(hls[2]).toBe("-map");
      // optional map: an audio source without an audio stream must not fail ffmpeg
      expect(hls[3]).toBe("1:a:0?");
      expect(hls[hls.indexOf("-c:a") + 1]).toBe("aac");
    });

    it(`${name}: no audio mapping without an audio source`, () => {
      const args = build({ ...base, hlsAudioSource: undefined });
      expect(args).not.toContain("1:a:0");
      expect(args).not.toContain("1:a:0?");
      expect(args).not.toContain("-c:a");
      expect(args.filter((a) => a === "-i")).toHaveLength(1);
    });
  }

  it("copy: the HLS output repeats -c:v copy instead of inheriting it", () => {
    // Without it the second output silently re-encodes with ffmpeg's default
    // encoder, which is what made copy mode's segments 10 s and CPU-bound.
    const hls = hlsPart(buildVideoCopyArgs(base));
    expect(hls).toContain("-c:v");
    expect(hls[hls.indexOf("-c:v") + 1]).toBe("copy");
    expect(hls).not.toContain("libx264");
  });
});

describe("viewer HLS: lowLatency", () => {
  it("transcode: adds a 1 s keyframe grid to the HLS output", () => {
    const hls = hlsPart(buildVideoStreamArgs({ ...base, lowLatency: true }));
    expect(hls[hls.indexOf("-g") + 1]).toBe("25");
    expect(hls[hls.indexOf("-keyint_min") + 1]).toBe("25");
  });

  it("transcode: off by default, so the encoder GOP decides the segment length", () => {
    const hls = hlsPart(buildVideoStreamArgs(base));
    expect(hls).not.toContain("-g");
    expect(hls).not.toContain("-keyint_min");
  });

  it("copy: changes nothing, the source GOP is the floor", () => {
    const off = buildVideoCopyArgs(base);
    const on = buildVideoCopyArgs({ ...base, lowLatency: true });
    expect(on).toEqual(off);
  });
});
