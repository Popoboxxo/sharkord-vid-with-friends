/**
 * Unit tests for StreamManager.
 *
 * Covers state tracking, cleanup, pause/resume and the temp-file sweep.
 * Producer/codec declaration is covered by tests/unit/streaming-setup.test.ts
 * (StreamManager no longer carries a second implementation of it).
 *
 * Referenced by: REQ-003, REQ-013, REQ-015, REQ-016, REQ-037
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { StreamManager } from "../../src/stream/stream-manager";
import type { ChannelStreamResources } from "../../src/types/stream";

type FakeResources = {
  resources: ChannelStreamResources;
  closed: string[];
  signals: string[];
};

const makeResources = (): FakeResources => {
  const closed: string[] = [];
  const signals: string[] = [];
  const transport = (name: string) => ({
    id: name,
    closed: false,
    tuple: { localPort: 40000 },
    close: () => { closed.push(name); },
    produce: async () => ({}),
  });
  const producer = (name: string) => ({
    id: name,
    kind: "video" as const,
    closed: false,
    close: () => { closed.push(name); },
    observer: { on: () => {}, off: () => {} },
  });
  const proc = () => ({
    process: { kill: (signal?: string) => { signals.push(String(signal)); } },
    kill: () => { closed.push("process"); },
    getLastPtsSeconds: () => 0,
  });

  const resources = {
    audioTransport: transport("audioTransport"),
    videoTransport: transport("videoTransport"),
    audioProducer: producer("audioProducer"),
    videoProducer: producer("videoProducer"),
    videoProcess: proc(),
    audioProcess: proc(),
    streamHandle: { streamId: 1, remove: () => { closed.push("streamHandle"); }, update: () => {} },
    router: {
      id: "router",
      closed: false,
      close: () => {},
      createPlainTransport: async () => ({}),
      on: () => {},
      off: () => {},
    },
  } as unknown as ChannelStreamResources;

  return { resources, closed, signals };
};

describe("StreamManager", () => {
  let streamManager: StreamManager;
  const channelId = 42;

  beforeEach(() => {
    streamManager = new StreamManager();
  });

  it("[REQ-015] should track active state per channel", () => {
    expect(streamManager.isActive(channelId)).toBe(false);

    const { resources } = makeResources();
    streamManager.setActive(channelId, resources);

    expect(streamManager.isActive(channelId)).toBe(true);
    expect(streamManager.getResources(channelId)).toBe(resources);
  });

  it("[REQ-016] should cleanup all resources for a channel", () => {
    const { resources, closed } = makeResources();
    streamManager.setActive(channelId, resources);

    streamManager.cleanup(channelId);

    expect(streamManager.isActive(channelId)).toBe(false);
    expect(closed).toContain("audioTransport");
    expect(closed).toContain("videoTransport");
    expect(closed).toContain("audioProducer");
    expect(closed).toContain("videoProducer");
    expect(closed).toContain("streamHandle");
  });

  it("[REQ-016] should handle cleanup of non-existent channel gracefully", () => {
    expect(() => streamManager.cleanup(999)).not.toThrow();
  });

  it("[REQ-016] should cleanup all channels at once", () => {
    for (const id of [1, 2, 3]) {
      streamManager.setActive(id, makeResources().resources);
    }

    expect(streamManager.isActive(1)).toBe(true);
    expect(streamManager.isActive(2)).toBe(true);
    expect(streamManager.isActive(3)).toBe(true);

    streamManager.cleanupAll();

    expect(streamManager.isActive(1)).toBe(false);
    expect(streamManager.isActive(2)).toBe(false);
    expect(streamManager.isActive(3)).toBe(false);
  });

  it("[REQ-016] runs cleanup hooks on teardown", () => {
    const { resources } = makeResources();
    streamManager.setActive(channelId, resources);
    let ran = 0;
    streamManager.addCleanupHook(channelId, () => { ran += 1; });

    streamManager.cleanup(channelId);

    expect(ran).toBe(1);
  });

  it("[REQ-003] should generate unique SSRCs", () => {
    const ssrc1 = streamManager.generateSsrc();
    const ssrc2 = streamManager.generateSsrc();

    expect(ssrc1).toBeGreaterThan(0);
    expect(ssrc2).toBeGreaterThan(0);
    expect(ssrc1).not.toBe(ssrc2);
  });

  it("[REQ-013] pause freezes the ffmpeg pipelines, resume continues them", () => {
    const { resources, signals } = makeResources();
    streamManager.setActive(channelId, resources);

    expect(streamManager.pauseChannelStream(channelId)).toBe(true);
    expect(signals).toEqual(["SIGSTOP", "SIGSTOP"]);

    expect(streamManager.resumeChannelStream(channelId)).toBe(true);
    expect(signals).toEqual(["SIGSTOP", "SIGSTOP", "SIGCONT", "SIGCONT"]);
  });

  it("[REQ-013] pause/resume report false without an active stream", () => {
    expect(streamManager.pauseChannelStream(999)).toBe(false);
    expect(streamManager.resumeChannelStream(999)).toBe(false);
  });

  it("[REQ-037] sweep keeps temp files of a live stream protected", () => {
    const { resources } = makeResources();
    resources.videoTempFile = "/tmp/definitely-not-a-real-temp-file-video.mp4";
    streamManager.setActive(channelId, resources);

    expect(() => streamManager.sweepOrphanedTempFiles()).not.toThrow();
  });
});
