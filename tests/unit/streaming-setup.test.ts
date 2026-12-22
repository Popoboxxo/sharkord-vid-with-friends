/**
 * Unit tests for the video codec setup helpers used by the producer path:
 * profile-aware payload type selection and the mode → declaration coupling.
 *
 * Referenced by: REQ-002
 */
import { describe, it, expect } from "bun:test";
import {
  buildVideoCodecParams,
  pickH264PayloadType,
  resolveVideoCodecSource,
  routerHasH264Profile,
} from "../../src/services/streaming-setup";

const h264Router = (entries: Array<{ pt: number; profileLevelId?: string }>) => ({
  rtpCapabilities: {
    codecs: [
      ...entries.map((e) => ({
        mimeType: "video/H264",
        preferredPayloadType: e.pt,
        clockRate: 90000,
        parameters: {
          "packetization-mode": 1,
          ...(e.profileLevelId ? { "profile-level-id": e.profileLevelId } : {}),
        },
      })),
      { mimeType: "audio/opus", preferredPayloadType: 111, clockRate: 48000, channels: 2 },
    ],
  },
});

describe("streaming-setup", () => {
  describe("pickH264PayloadType", () => {
    it("[REQ-002] prefers the H264 entry with the matching profile-level-id", () => {
      const router = h264Router([
        { pt: 100, profileLevelId: "42e01f" },
        { pt: 101, profileLevelId: "640028" },
        { pt: 102, profileLevelId: "4d001f" },
      ]);

      expect(pickH264PayloadType(router, "640028")).toBe(101);
      expect(pickH264PayloadType(router, "42e01f")).toBe(100);
    });

    it("[REQ-002] matches despite differing constraint flags (same profile+level)", () => {
      const router = h264Router([{ pt: 100, profileLevelId: "42e01f" }]);

      // 42c01f = same profile (66) and level (31), different constraint flags.
      expect(pickH264PayloadType(router, "42c01f")).toBe(100);
    });

    it("[REQ-002] warns with both values and uses the first entry when nothing matches", () => {
      const router = h264Router([
        { pt: 100, profileLevelId: "42e01f" },
        { pt: 101, profileLevelId: "4d001f" },
      ]);
      const warnings: string[] = [];

      const pt = pickH264PayloadType(router, "640028", { warn: (...m) => warnings.push(m.map(String).join(" ")) });

      expect(pt).toBe(100);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("640028"); // declared
      expect(warnings[0]).toContain("42e01f"); // offered
      expect(warnings[0]).toContain("WARNING");
    });

    it("[REQ-002] falls back to PT 96 when the router has no H264 at all", () => {
      const router = { rtpCapabilities: { codecs: [{ mimeType: "video/VP8", preferredPayloadType: 96 }] } };

      expect(pickH264PayloadType(router, "640028")).toBe(96);
    });
  });

  describe("buildVideoCodecParams", () => {
    it("[REQ-002] couples the declaration to the pipeline mode", () => {
      // Transcode is pinned to Baseline 3.1 (the router offers 42e01f): the
      // resolution no longer changes the declaration.
      expect(buildVideoCodecParams({ mode: "transcode" })).toEqual({
        "packetization-mode": 1,
        "level-asymmetry-allowed": 1,
        "profile-level-id": "42e01f",
      });

      expect(buildVideoCodecParams({ mode: "transcode", width: 1920, height: 1080 })[
        "profile-level-id"
      ]).toBe("42e01f");

      expect(buildVideoCodecParams({ mode: "copy", profile: "High", level: 40 })).toEqual({
        "packetization-mode": 1,
        "level-asymmetry-allowed": 1,
        "profile-level-id": "640028",
      });
    });

    it("[REQ-002] defaults to the transcode declaration", () => {
      expect(buildVideoCodecParams({})["profile-level-id"]).toBe("42e01f");
    });

    it("[REQ-002] routerHasH264Profile only matches declared profile-level-ids", () => {
      const router = {
        rtpCapabilities: {
          codecs: [
            { mimeType: "video/H264", preferredPayloadType: 104, parameters: { "profile-level-id": "42e01f" } },
            { mimeType: "audio/opus", preferredPayloadType: 111 },
          ],
        },
      };
      expect(routerHasH264Profile(router, "42e01f")).toBe(true);
      expect(routerHasH264Profile(router, "42E01F")).toBe(true);
      expect(routerHasH264Profile(router, "640028")).toBe(false);
      expect(routerHasH264Profile({}, "42e01f")).toBe(false);
    });
  });

  describe("resolveVideoCodecSource", () => {
    it("[REQ-002] without a probeable input falls back per mode and logs a warning", async () => {
      const logs: string[] = [];
      const copy = await resolveVideoCodecSource("/nonexistent/video.ts", "copy", {
        log: (...m) => logs.push(m.map(String).join(" ")),
      });

      expect(copy.mode).toBe("copy");
      expect(buildVideoCodecParams(copy)["profile-level-id"]).toBe("640028");
      expect(logs.some((line) => line.includes("WARNING"))).toBe(true);

      // Transcode: pinned Baseline 3.1, no resolution involved.
      expect(buildVideoCodecParams(await resolveVideoCodecSource(undefined, "transcode"))[
        "profile-level-id"
      ]).toBe("42e01f");
    });
  });
});
