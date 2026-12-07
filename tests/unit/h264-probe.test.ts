/**
 * Unit tests for the ffprobe profile probe and its parsing.
 *
 * The probe is what turns "profile=High, level=40" from the real bitstream into
 * the producer's declared profile-level-id. Parsing and arg building are pure
 * and tested here; the actual ffprobe run is exercised separately against a
 * real file (tests/integration/h264-probe-real.test.ts).
 *
 * Referenced by: REQ-002
 */
import { describe, it, expect } from "bun:test";
import {
  buildFfprobeArgs,
  parseFfprobeProfileOutput,
} from "../../src/stream/h264-probe";

describe("h264-probe", () => {
  describe("buildFfprobeArgs", () => {
    it("[REQ-002] asks only for the first video stream's profile and level as JSON", () => {
      const args = buildFfprobeArgs("/tmp/video.ts", "/usr/bin/ffprobe");

      expect(args[0]).toBe("/usr/bin/ffprobe");
      expect(args).toContain("-select_streams");
      expect(args[args.indexOf("-select_streams") + 1]).toBe("v:0");
      expect(args[args.indexOf("-show_entries") + 1]).toBe("stream=profile,level,width,height");
      expect(args[args.indexOf("-of") + 1]).toBe("json");
      expect(args[args.length - 1]).toBe("/tmp/video.ts");
    });
  });

  describe("parseFfprobeProfileOutput", () => {
    it("[REQ-002] parses the measured High 4.0 output", () => {
      const stdout = JSON.stringify({
        programs: [],
        stream_groups: [],
        streams: [{ profile: "High", width: 1920, height: 1080, level: 40 }],
      });

      expect(parseFfprobeProfileOutput(stdout)).toEqual({
        profile: "High",
        level: 40,
        width: 1920,
        height: 1080,
      });
    });

    it("[REQ-002] parses a string level (level names)", () => {
      const stdout = JSON.stringify({ streams: [{ profile: "Constrained Baseline", level: "3.1" }] });

      expect(parseFfprobeProfileOutput(stdout)).toEqual({
        profile: "Constrained Baseline",
        level: "3.1",
      });
    });

    it("[REQ-002] returns null when there is no video stream", () => {
      expect(parseFfprobeProfileOutput(JSON.stringify({ streams: [] }))).toBeNull();
      expect(parseFfprobeProfileOutput(JSON.stringify({}))).toBeNull();
    });

    it("[REQ-002] returns null on invalid JSON instead of throwing", () => {
      expect(parseFfprobeProfileOutput("not json")).toBeNull();
      expect(parseFfprobeProfileOutput("")).toBeNull();
    });
  });
});
