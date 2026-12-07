/**
 * Unit tests for StreamManager.
 *
 * TDD: Tests written BEFORE implementation.
 * Tests the Mediasoup transport/producer lifecycle management
 * using mock objects (no actual mediasoup/ffmpeg needed).
 *
 * Referenced by: REQ-002, REQ-003, REQ-015, REQ-016
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { StreamManager, type TransportResources } from "../../src/stream/stream-manager";
import {
  createMockRouter,
  createMockPluginContext,
  type MockPluginContext,
  type MockTransport,
} from "../integration/mock-plugin-context";

describe("StreamManager", () => {
  let streamManager: StreamManager;
  let ctx: MockPluginContext;
  const channelId = 42;

  beforeEach(() => {
    ctx = createMockPluginContext();
    streamManager = new StreamManager();
  });

  // --- REQ-002: Transport + Producer creation ---

  it("[REQ-002] should create audio and video transports for a channel", async () => {
    const router = createMockRouter();
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);

    expect(resources.audioTransport).toBeTruthy();
    expect(resources.videoTransport).toBeTruthy();
    expect(resources.audioTransport.closed).toBe(false);
    expect(resources.videoTransport.closed).toBe(false);
  });

  it("[REQ-002] should create producers with correct codec params", async () => {
    const router = createMockRouter();
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    const producers = await streamManager.createProducers(router, resources);

    expect(producers.audioProducer).toBeTruthy();
    expect(producers.videoProducer).toBeTruthy();
    expect(producers.audioProducer.kind).toBe("audio");
    expect(producers.videoProducer.kind).toBe("video");
  });

  it("[REQ-002] should use H264 codec with packetization/profile parameters", async () => {
    const router = createMockRouter();
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    await streamManager.createProducers(router, resources);

    const videoTransport = resources.videoTransport as MockTransport;
    const produceCall = (videoTransport.produceCalls[0] ?? {}) as {
      rtpParameters?: { codecs?: Array<{ mimeType?: string; parameters?: Record<string, unknown> }> };
    };
    const codec = produceCall.rtpParameters?.codecs?.[0];

    expect(codec?.mimeType).toBe("video/H264");
    expect(codec?.parameters?.["packetization-mode"]).toBe(1);
    expect(codec?.parameters?.["level-asymmetry-allowed"]).toBe(1);
    // Default mode is transcode (libx264 baseline) with no probed resolution:
    // documented fallback is Baseline 4.0, NOT a hardcoded 42e01f.
    expect(codec?.parameters?.["profile-level-id"]).toBe("42e028");

    // With a probed 720p source the transcode level is 3.1:
    const resources720 = await streamManager.createTransports(router, ip, undefined);
    await streamManager.createProducers(router, resources720, { width: 1280, height: 720 });
    const video720 = resources720.videoTransport as MockTransport;
    const codec720 = ((video720.produceCalls[0] ?? {}) as {
      rtpParameters?: { codecs?: Array<{ parameters?: Record<string, unknown> }> };
    }).rtpParameters?.codecs?.[0];
    expect(codec720?.parameters?.["profile-level-id"]).toBe("42e01f");
  });

  it("[REQ-002] should declare the source profile-level-id in copy mode (High 4.0)", async () => {
    const router = createMockRouter();
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    await streamManager.createProducers(router, resources, {
      mode: "copy",
      profile: "High",
      level: 40,
    });

    const videoTransport = resources.videoTransport as MockTransport;
    const codec = ((videoTransport.produceCalls[0] ?? {}) as {
      rtpParameters?: { codecs?: Array<{ parameters?: Record<string, unknown> }> };
    }).rtpParameters?.codecs?.[0];

    // The measured source is High 4.0 (ffprobe: profile=High, level=40).
    // It must NOT stay hardcoded at the Baseline 3.1 id anymore.
    expect(codec?.parameters?.["profile-level-id"]).toBe("640028");
    expect(codec?.parameters?.["profile-level-id"]).not.toBe("42e01f");
    expect(codec?.parameters?.["packetization-mode"]).toBe(1);
    expect(codec?.parameters?.["level-asymmetry-allowed"]).toBe(1);
  });

  it("[REQ-002] should declare the source profile-level-id in copy mode (Baseline 3.1)", async () => {
    const router = createMockRouter();
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    await streamManager.createProducers(router, resources, {
      mode: "copy",
      profile: "Baseline",
      level: 31,
    });

    const videoTransport = resources.videoTransport as MockTransport;
    const codec = ((videoTransport.produceCalls[0] ?? {}) as {
      rtpParameters?: { codecs?: Array<{ parameters?: Record<string, unknown> }> };
    }).rtpParameters?.codecs?.[0];

    expect(codec?.parameters?.["profile-level-id"]).toBe("42e01f");
  });

  it("[REQ-002] should fall back to High 4.0 when the source profile is unknown", async () => {
    const router = createMockRouter();
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    await streamManager.createProducers(router, resources, { mode: "copy" });

    const videoTransport = resources.videoTransport as MockTransport;
    const codec = ((videoTransport.produceCalls[0] ?? {}) as {
      rtpParameters?: { codecs?: Array<{ parameters?: Record<string, unknown> }> };
    }).rtpParameters?.codecs?.[0];

    expect(codec?.parameters?.["profile-level-id"]).toBe("640028");
  });

  // --- REQ-015: Track channel state ---

  it("[REQ-015] should track active state per channel", async () => {
    expect(streamManager.isActive(channelId)).toBe(false);

    streamManager.setActive(channelId, {
      audioTransport: createMockRouter() as unknown as TransportResources["audioTransport"],
    } as never);

    expect(streamManager.isActive(channelId)).toBe(true);
  });

  // --- REQ-016: Cleanup ---

  it("[REQ-016] should cleanup all resources for a channel", async () => {
    const router = createMockRouter();
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    const producers = await streamManager.createProducers(router, resources);

    streamManager.setActive(channelId, {
      ...resources,
      ...producers,
      videoProcess: null,
      audioProcess: null,
      streamHandle: null,
      router,
    });

    expect(streamManager.isActive(channelId)).toBe(true);

    streamManager.cleanup(channelId);

    expect(streamManager.isActive(channelId)).toBe(false);
    expect(resources.audioTransport.closed).toBe(true);
    expect(resources.videoTransport.closed).toBe(true);
    expect(producers.audioProducer.closed).toBe(true);
    expect(producers.videoProducer.closed).toBe(true);
  });

  it("[REQ-016] should handle cleanup of non-existent channel gracefully", () => {
    expect(() => streamManager.cleanup(999)).not.toThrow();
  });

  it("[REQ-016] should cleanup all channels at once", async () => {
    for (const chId of [1, 2, 3]) {
      const router = createMockRouter();
      const resources = await streamManager.createTransports(router, "127.0.0.1", undefined);
      const producers = await streamManager.createProducers(router, resources);
      streamManager.setActive(chId, {
        ...resources,
        ...producers,
        videoProcess: null,
        audioProcess: null,
        streamHandle: null,
        router,
      });
    }

    expect(streamManager.isActive(1)).toBe(true);
    expect(streamManager.isActive(2)).toBe(true);
    expect(streamManager.isActive(3)).toBe(true);

    streamManager.cleanupAll();

    expect(streamManager.isActive(1)).toBe(false);
    expect(streamManager.isActive(2)).toBe(false);
    expect(streamManager.isActive(3)).toBe(false);
  });

  // --- REQ-003: SSRC generation for sync ---

  it("[REQ-003] should generate unique SSRCs", () => {
    const ssrc1 = streamManager.generateSsrc();
    const ssrc2 = streamManager.generateSsrc();

    expect(ssrc1).toBeGreaterThan(0);
    expect(ssrc2).toBeGreaterThan(0);
    expect(ssrc1).not.toBe(ssrc2);
  });

  it("[REQ-002] should prefer router payload types when available", async () => {
    const router = createMockRouter({
      codecs: [
        {
          mimeType: "video/H264",
          preferredPayloadType: 102,
          clockRate: 90000,
          parameters: {
            "packetization-mode": 1,
            "level-asymmetry-allowed": 1,
            "profile-level-id": "42e01f",
          },
        },
        {
          mimeType: "audio/opus",
          preferredPayloadType: 110,
          clockRate: 48000,
          channels: 2,
          parameters: { "minptime": 10, "useinbandfec": 1 },
        },
      ],
    });
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    const producers = await streamManager.createProducers(router, resources);

    const videoTransport = resources.videoTransport as MockTransport;
    const audioTransport = resources.audioTransport as MockTransport;
    const videoCall = (videoTransport.produceCalls[0] ?? {}) as {
      rtpParameters?: { codecs?: Array<{ payloadType?: number }> };
    };
    const audioCall = (audioTransport.produceCalls[0] ?? {}) as {
      rtpParameters?: { codecs?: Array<{ payloadType?: number }> };
    };

    expect(videoCall.rtpParameters?.codecs?.[0]?.payloadType).toBe(102);
    expect(audioCall.rtpParameters?.codecs?.[0]?.payloadType).toBe(110);
    expect(producers.videoPayloadType).toBe(102);
    expect(producers.audioPayloadType).toBe(110);
  });

  // --- REQ-002: Router codec selection by profile-level-id ---

  const captureWarn = async (fn: () => Promise<void>): Promise<string[]> => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      await fn();
    } finally {
      console.warn = original;
    }
    return warnings;
  };

  it("[REQ-002] should pick the router H264 entry whose profile-level-id matches the bitstream", async () => {
    const router = createMockRouter({
      codecs: [
        {
          mimeType: "video/H264",
          preferredPayloadType: 100,
          clockRate: 90000,
          parameters: { "packetization-mode": 1, "profile-level-id": "42e01f" },
        },
        {
          mimeType: "video/H264",
          preferredPayloadType: 101,
          clockRate: 90000,
          parameters: { "packetization-mode": 1, "profile-level-id": "640028" },
        },
        {
          mimeType: "audio/opus",
          preferredPayloadType: 111,
          clockRate: 48000,
          channels: 2,
          parameters: { minptime: 10, useinbandfec: 1 },
        },
      ],
    });
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    const producers = await streamManager.createProducers(router, resources, {
      mode: "copy",
      profile: "High",
      level: 40,
    });

    const videoTransport = resources.videoTransport as MockTransport;
    const videoCall = (videoTransport.produceCalls[0] ?? {}) as {
      rtpParameters?: { codecs?: Array<{ payloadType?: number; parameters?: Record<string, unknown> }> };
    };

    // High 4.0 must select PT 101, not the first H264 entry (100, Baseline).
    expect(videoCall.rtpParameters?.codecs?.[0]?.payloadType).toBe(101);
    expect(producers.videoPayloadType).toBe(101);
    expect(videoCall.rtpParameters?.codecs?.[0]?.parameters?.["profile-level-id"]).toBe("640028");
  });

  it("[REQ-002] should warn with both values when no router H264 entry matches", async () => {
    const router = createMockRouter({
      codecs: [
        {
          mimeType: "video/H264",
          preferredPayloadType: 100,
          clockRate: 90000,
          parameters: { "packetization-mode": 1, "profile-level-id": "42e01f" },
        },
      ],
    });
    const { ip } = ctx.actions.voice.getListenInfo();

    const resources = await streamManager.createTransports(router, ip, undefined);
    let producers: Awaited<ReturnType<StreamManager["createProducers"]>> | undefined;
    const warnings = await captureWarn(async () => {
      producers = await streamManager.createProducers(router, resources, {
        mode: "copy",
        profile: "High",
        level: 40,
      });
    });

    // Falls back to the only entry, but never silently: the warning names the
    // declared (640028) and offered (42e01f) ids.
    expect(producers?.videoPayloadType).toBe(100);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("640028");
    expect(warnings[0]).toContain("42e01f");
    expect(warnings[0]).toContain("WARNING");
  });
});
