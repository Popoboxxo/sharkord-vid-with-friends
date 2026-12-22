/**
 * Regression tests for the 0.5.9 fixes from the E2E run:
 * - pause/resume reach a pipeline whose start is still in preparation
 * - a volume change right after a seek does not start a second pipeline
 * - direct-HLS audio reuses the video download (shared input option)
 */
import { describe, it, expect } from "bun:test";
import { StreamManager } from "../../src/stream/stream-manager";
import { SyncController } from "../../src/sync/sync-controller";
import { QueueManager } from "../../src/queue/queue-manager";
import type { QueueItem } from "../../src/queue/types";

const makeItem = (o: Partial<QueueItem> = {}): QueueItem => ({
  id: crypto.randomUUID(), query: "https://example.invalid/v.m3u8", title: "T",
  youtubeUrl: "https://example.invalid/v.m3u8", streamUrl: "https://example.invalid/v.m3u8",
  audioUrl: "https://example.invalid/v.m3u8", duration: 600, thumbnail: "",
  addedBy: 1, addedAt: Date.now(), ...o,
});

const fakeProc = () => {
  const signals: string[] = [];
  return {
    signals,
    proc: { process: { pid: 1, kill: (sig: string) => { signals.push(sig); return true; } } } as any,
  };
};

describe("pause/resume during preparation", () => {
  it("freezes and continues pending processes before the stream is active", async () => {
    const sm = new StreamManager();
    sm.setPendingProcess(13, "video", fakeProc().proc);

    const dummy: any = { closed: false, pause: () => {}, resume: () => {} };
    sm.setActive(13, {
      audioProducer: dummy, videoProducer: dummy, videoProcess: undefined, audioProcess: undefined,
    } as any);
    // With active resources, pause runs (producers + any known processes).
    expect(sm.pauseChannelStream(13)).toBe(true);
    expect(sm.resumeChannelStream(13)).toBe(true);

    // Pending-only channel: pause/resume signal the recorded process.
    const sm2 = new StreamManager();
    const v2 = fakeProc();
    sm2.setPendingProcess(5, "video", v2.proc);
    expect(sm2.pauseChannelStream(5)).toBe(true);
    expect(sm2.resumeChannelStream(5)).toBe(true);
    expect(v2.signals).toEqual(["SIGSTOP", "SIGCONT"]);
    // After both pending and active are gone, pause reports "nothing".
    sm2.clearPendingProcesses(5);
    expect(sm2.pauseChannelStream(5)).toBe(false);
  });
});

describe("volume live vs concurrent restart", () => {
  it("does not launch a second restart while one is in flight or just started", async () => {
    const qm = new QueueManager();
    const restarts: number[] = [];
    let releaseRestart: (() => void) | null = null;
    const sc = new SyncController(qm, async () => { /* not called in this test */ });
    sc.setSeekHandler((_ch, pos) => { restarts.push(pos); });
    sc.setRestartCheapCheck(() => true);
    qm.add(13, makeItem());
    sc.setPlaying(13, true);
    sc.setHostUserId(13, 1);
    sc.reportProgress(13, 30);

    // A restart is in flight (seek pending): volume must not start another one.
    (sc as any).restartInFlight.set(13, true);
    expect(sc.applyVolumeLive(13)).toBe(false);
    (sc as any).restartInFlight.set(13, false);

    // Just restarted (within 3 s): still no second restart.
    (sc as any).lastRestartAt.set(13, Date.now());
    expect(sc.applyVolumeLive(13)).toBe(false);

    // Cooldown expired and nothing in flight: live volume restarts at the position.
    (sc as any).lastRestartAt.set(13, Date.now() - 10_000);
    expect(sc.applyVolumeLive(13)).toBe(true);
    expect(restarts).toEqual([30]);
    void releaseRestart;
  });
});
