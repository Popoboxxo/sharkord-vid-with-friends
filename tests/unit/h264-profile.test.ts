/**
 * Unit tests for the H.264 profile/level mapping.
 *
 * The producer's declared `profile-level-id` must describe the bitstream that
 * is actually sent. These tests pin the mapping used for that declaration,
 * including the documented fallback.
 *
 * Referenced by: REQ-002
 */
import { describe, it, expect } from "bun:test";
import {
  FALLBACK_PROFILE_LEVEL_ID,
  baselineLevelIdcForResolution,
  normalizeLevelIdc,
  profileLevelId,
  profileLevelIdForMode,
  profileLevelIdsMatch,
  parseProfileLevelId,
} from "../../src/stream/h264-profile";

describe("h264-profile", () => {
  describe("profileLevelId", () => {
    it("[REQ-002] maps High/40 to 640028 (the measured source profile)", () => {
      expect(profileLevelId("High", 40)).toBe("640028");
      expect(profileLevelId("High", "40")).toBe("640028");
      expect(profileLevelId("high", "4.0")).toBe("640028");
    });

    it("[REQ-002] maps Baseline/31 to 42e01f", () => {
      expect(profileLevelId("Baseline", 31)).toBe("42e01f");
      expect(profileLevelId("Constrained Baseline", "3.1")).toBe("42e01f");
      expect(profileLevelId("constrained baseline", 31)).toBe("42e01f");
    });

    it("[REQ-002] maps Main and other known profiles", () => {
      expect(profileLevelId("Main", 31)).toBe("4d001f");
      expect(profileLevelId("Main", "4.1")).toBe("4d0029");
      expect(profileLevelId("High 10", 51)).toBe("6e0033");
    });

    it("[REQ-002] falls back to High 4.0 for unknown profile or level", () => {
      // Documented fallback: an unknown profile name or unparsable level must
      // never produce a half-correct declaration.
      expect(profileLevelId("SomethingNew", 40)).toBe(FALLBACK_PROFILE_LEVEL_ID);
      expect(profileLevelId("High", undefined)).toBe(FALLBACK_PROFILE_LEVEL_ID);
      expect(profileLevelId(undefined, undefined)).toBe(FALLBACK_PROFILE_LEVEL_ID);
      expect(profileLevelId("", "")).toBe(FALLBACK_PROFILE_LEVEL_ID);
      expect(profileLevelId("High", "not-a-level")).toBe(FALLBACK_PROFILE_LEVEL_ID);
      expect(FALLBACK_PROFILE_LEVEL_ID).toBe("640028");
    });
  });

  describe("normalizeLevelIdc", () => {
    it("[REQ-002] accepts idc numbers and level names", () => {
      expect(normalizeLevelIdc(40)).toBe(40);
      expect(normalizeLevelIdc("40")).toBe(40);
      expect(normalizeLevelIdc("4.0")).toBe(40);
      expect(normalizeLevelIdc("4.1")).toBe(41);
      expect(normalizeLevelIdc("Level 3.1")).toBe(31);
      expect(normalizeLevelIdc(4.1)).toBe(41);
    });

    it("[REQ-002] returns null for missing or invalid levels", () => {
      expect(normalizeLevelIdc(undefined)).toBeNull();
      expect(normalizeLevelIdc(null)).toBeNull();
      expect(normalizeLevelIdc("")).toBeNull();
      expect(normalizeLevelIdc(0)).toBeNull();
      expect(normalizeLevelIdc("abc")).toBeNull();
    });
  });

  describe("parseProfileLevelId / profileLevelIdsMatch", () => {
    it("[REQ-002] parses the three fields", () => {
      expect(parseProfileLevelId("640028")).toEqual({
        profileIdc: 0x64,
        constraintFlags: 0x00,
        levelIdc: 0x28,
      });
      expect(parseProfileLevelId("42E01F")).toEqual({
        profileIdc: 0x42,
        constraintFlags: 0xe0,
        levelIdc: 0x1f,
      });
      expect(parseProfileLevelId("nope")).toBeNull();
      expect(parseProfileLevelId(undefined)).toBeNull();
    });

    it("[REQ-002] matches on profile and level, ignoring constraint flags", () => {
      expect(profileLevelIdsMatch("640028", "640028")).toBe(true);
      // Same profile (66) and level (31), different constraint flags.
      expect(profileLevelIdsMatch("42c01f", "42e01f")).toBe(true);
      // Different level: 3.1 vs 4.0 is a real mismatch.
      expect(profileLevelIdsMatch("42e01f", "640028")).toBe(false);
      expect(profileLevelIdsMatch("42e01f", "42e02a")).toBe(false);
      expect(profileLevelIdsMatch("42e01f", undefined)).toBe(false);
    });
  });

  describe("profileLevelIdForMode", () => {
    it("[REQ-002] transcode mode declares Baseline at the level libx264 emits for the resolution", () => {
      // Measured with the local ffmpeg: baseline libx264 picks the level from
      // the frame size (360p→3.0, 720p→3.1, 1080p→4.0).
      expect(profileLevelIdForMode("transcode", { width: 640, height: 360 })).toBe("42e01e");
      expect(profileLevelIdForMode("transcode", { width: 1280, height: 720 })).toBe("42e01f");
      expect(profileLevelIdForMode("transcode", { width: 1920, height: 1080 })).toBe("42e028");
      // Unknown resolution keeps the documented fallback (High 4.0 source size).
      expect(profileLevelIdForMode("transcode", undefined)).toBe("42e028");
    });

    it("[REQ-002] copy mode declares the probed source profile", () => {
      expect(profileLevelIdForMode("copy", { profile: "High", level: 40 })).toBe("640028");
      expect(profileLevelIdForMode("copy", { profile: "Baseline", level: 31 })).toBe("42e01f");
      expect(profileLevelIdForMode("copy", undefined)).toBe(FALLBACK_PROFILE_LEVEL_ID);
    });
  });

  describe("baselineLevelIdcForResolution", () => {
    it("[REQ-002] picks the smallest level that fits the frame size", () => {
      expect(baselineLevelIdcForResolution(640, 360)).toBe(30);
      expect(baselineLevelIdcForResolution(1280, 720)).toBe(31);
      expect(baselineLevelIdcForResolution(1920, 1080)).toBe(40);
      expect(baselineLevelIdcForResolution(1920, 1088)).toBe(40);
      expect(baselineLevelIdcForResolution(2560, 1440)).toBe(42);
    });

    it("[REQ-002] returns 4.0 for a missing or invalid resolution", () => {
      expect(baselineLevelIdcForResolution(undefined, undefined)).toBe(40);
      expect(baselineLevelIdcForResolution(0, 1080)).toBe(40);
      expect(baselineLevelIdcForResolution(1920, -1)).toBe(40);
    });
  });
});
