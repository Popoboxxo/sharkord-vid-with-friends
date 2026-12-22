/**
 * StreamManager — manages Mediasoup transports, producers, and ffmpeg processes per channel.
 *
 * Handles the complete lifecycle: create transports → create producers → spawn ffmpeg → cleanup.
 *
 * Referenced by: REQ-002, REQ-003, REQ-015, REQ-016, REQ-044
 */
import type {
  TransportResources,
  ProducerResources,
  RouterLike,
  ChannelStreamResources,
  VideoCodecSource,
  VideoPipelineMode,
} from "../types/stream";
import type { WatchdogOptions } from "./stream-watchdog";
import { AUDIO_CODEC, VIDEO_CODEC, VIDEO_CODEC_PARAMS } from "../utils/constants";
import { unlinkSync, existsSync } from "fs";
import { StreamWatchdog } from "./stream-watchdog";
import { sweepOrphanedTempFiles } from "../utils/temp-cleanup";
import { profileLevelIdForMode, profileLevelIdsMatch } from "./h264-profile";

export * from "../types/stream";
export { StreamWatchdog } from "./stream-watchdog";

/** A temp file younger than this is assumed to belong to a running preparation. */
const ORPHAN_MIN_AGE_MS = 10 * 60 * 1000;

// ---- StreamManager ----

export class StreamManager {
  private readonly activeStreams = new Map<number, ChannelStreamResources>();
  /** Processes of starts still in preparation (see setPendingProcess). */
  private readonly pendingProcesses = new Map<number, { videoProcess?: ChannelStreamResources["videoProcess"]; audioProcess?: ChannelStreamResources["audioProcess"] }>();
  private readonly watchdog = new StreamWatchdog();

  /** Generate a random SSRC value for RTP. (REQ-003) */
  generateSsrc(): number {
    return Math.floor(Math.random() * 1_000_000_000) + 1;
  }

  /** Check if a channel has an active stream. */
  isActive(channelId: number): boolean {
    return this.activeStreams.has(channelId);
  }

  /** Register active stream resources for a channel. (REQ-015) */
  setActive(channelId: number, resources: ChannelStreamResources): void {
    this.activeStreams.set(channelId, resources);
  }

  /**
   * Record a process of a start that is still in preparation (no active
   * resources yet). Lets pause/resume reach a pipeline that is already
   * running while the partner track is still waiting for its download.
   */
  setPendingProcess(channelId: number, kind: "video" | "audio", process: ChannelStreamResources["videoProcess"]): void {
    if (!process) return;
    const entry = this.pendingProcesses.get(channelId) ?? {};
    if (kind === "video") entry.videoProcess = process;
    else entry.audioProcess = process;
    this.pendingProcesses.set(channelId, entry);
  }

  /** Drop the preparation processes once the stream is active or gone. */
  clearPendingProcesses(channelId: number): void {
    this.pendingProcesses.delete(channelId);
  }

  /** Get active stream resources for a channel. */
  getResources(channelId: number): ChannelStreamResources | undefined {
    return this.activeStreams.get(channelId);
  }

  /** Register a hook that runs when the channel's stream is torn down. */
  addCleanupHook(channelId: number, hook: () => void): void {
    const resources = this.activeStreams.get(channelId);
    if (!resources) return;
    if (!resources.cleanupHooks) resources.cleanupHooks = [];
    resources.cleanupHooks.push(hook);
  }

  /**
   * Pause active RTP stream for a channel (REQ-013).
   *
   * Pausing the producers only stops RTP forwarding: the ffmpeg pipelines would
   * keep reading at 1x and the video would jump ahead by the paused duration on
   * resume. The processes are frozen as well (SIGSTOP), so position, progress
   * and content stay where they were.
   */
  pauseChannelStream(channelId: number): boolean {
    const resources = this.activeStreams.get(channelId);
    const pending = this.pendingProcesses.get(channelId);
    if (!resources && !pending) return false;
    if (resources) {
      try {
        resources.audioProducer.pause?.();
        resources.videoProducer.pause?.();
      } catch { /* ignore */ }
    }
    // A pipeline that is still preparing has processes but no producers yet:
    // freezing the processes is enough, the start path re-applies the pause
    // when it registers the active stream.
    this.signalProcess(resources?.videoProcess ?? pending?.videoProcess, "SIGSTOP");
    this.signalProcess(resources?.audioProcess ?? pending?.audioProcess, "SIGSTOP");
    return true;
  }

  /** Resume paused RTP stream for a channel (REQ-013). */
  resumeChannelStream(channelId: number): boolean {
    const resources = this.activeStreams.get(channelId);
    const pending = this.pendingProcesses.get(channelId);
    if (!resources && !pending) return false;
    this.signalProcess(resources?.videoProcess ?? pending?.videoProcess, "SIGCONT");
    this.signalProcess(resources?.audioProcess ?? pending?.audioProcess, "SIGCONT");
    if (resources) {
      try {
        resources.audioProducer.resume?.();
        resources.videoProducer.resume?.();
      } catch { /* ignore */ }
    }
    return true;
  }

  private signalProcess(process: ChannelStreamResources["videoProcess"] | undefined, signal: "SIGSTOP" | "SIGCONT"): void {
    try {
      process?.process?.kill?.(signal);
    } catch { /* process may already be gone */ }
  }

  /**
   * Create audio and video PlainTransports on a router. (REQ-002)
   */
  async createTransports(
    router: RouterLike,
    ip: string,
    announcedAddress: string | undefined
  ): Promise<TransportResources> {
    const transportOptions = {
      listenIp: { ip, announcedIp: announcedAddress },
      rtcpMux: true,
      comedia: true,
      enableSrtp: false,
    };

    const [audioTransport, videoTransport] = await Promise.all([
      router.createPlainTransport(transportOptions),
      router.createPlainTransport(transportOptions),
    ]);

    return {
      audioTransport,
      videoTransport,
      audioSsrc: this.generateSsrc(),
      videoSsrc: this.generateSsrc(),
    };
  }

  /**
   * Create audio and video producers on the transports. (REQ-002)
   *
   * `videoCodec` carries the profile/level of the source bitstream (from
   * ffprobe) and the pipeline mode; omitting it keeps the transcode defaults
   * (libx264 baseline).
   */
  async createProducers(
    router: RouterLike,
    transports: TransportResources,
    videoCodec: VideoCodecSource = {}
  ): Promise<ProducerResources> {
    const { audioTransport, videoTransport, audioSsrc, videoSsrc } = transports;
    const mode: VideoPipelineMode = videoCodec.mode ?? "transcode";
    const profileLevelId = profileLevelIdForMode(mode, {
      profile: videoCodec.profile,
      level: videoCodec.level,
      width: videoCodec.width,
      height: videoCodec.height,
    });

    const audioPayloadType = this.getPayloadTypeFromRouter(router, AUDIO_CODEC.mimeType, AUDIO_CODEC.payloadType);
    const videoPayloadType = this.getPayloadTypeFromRouter(
      router,
      VIDEO_CODEC.mimeType,
      VIDEO_CODEC.payloadType,
      profileLevelId
    );

    const [audioProducer, videoProducer] = await Promise.all([
      audioTransport.produce({
        kind: "audio",
        rtpParameters: {
          codecs: [
            {
              mimeType: AUDIO_CODEC.mimeType,
              payloadType: audioPayloadType,
              clockRate: AUDIO_CODEC.clockRate,
              channels: AUDIO_CODEC.channels,
              parameters: { minptime: 10, useinbandfec: 1 },
              rtcpFeedback: [],
            },
          ],
          encodings: [{ ssrc: audioSsrc }],
        },
      }),
      videoTransport.produce({
        kind: "video",
        rtpParameters: {
          codecs: [
            {
              mimeType: VIDEO_CODEC.mimeType,
              payloadType: videoPayloadType,
              clockRate: VIDEO_CODEC.clockRate,
              parameters: {
                ...VIDEO_CODEC_PARAMS,
                "profile-level-id": profileLevelId,
              },
              rtcpFeedback: [
                { type: "nack" },
                { type: "nack", parameter: "pli" },
                { type: "ccm", parameter: "fir" },
              ],
            },
          ],
          encodings: [{ ssrc: videoSsrc }],
        },
      }),
    ]);

    return { audioProducer, videoProducer, audioPayloadType, videoPayloadType };
  }

  /**
   * Pick the router payload type for a codec.
   *
   * For H.264 the router usually offers several entries that differ only in
   * their `profile-level-id` parameter. Picking by mimeType alone can select an
   * entry whose profile the bitstream cannot satisfy, so `profileLevelId` (the
   * declaration we are about to send) is matched against each candidate's
   * parameters first. When nothing matches, the first H.264 entry is used and a
   * warning names both values: this exact mismatch is what made a black video
   * with no error in the log possible.
   */
  private getPayloadTypeFromRouter(
    router: RouterLike,
    mimeType: string,
    fallback: number,
    profileLevelId?: string
  ): number {
    const codecs = router.rtpCapabilities?.codecs ?? [];
    const matchingMime = codecs.filter(
      (codec) => codec.mimeType?.toLowerCase() === mimeType.toLowerCase()
    );
    if (matchingMime.length === 0) return fallback;

    if (profileLevelId) {
      const exact = matchingMime.find((codec) =>
        profileLevelIdsMatch(
          typeof codec.parameters?.["profile-level-id"] === "string"
            ? (codec.parameters["profile-level-id"] as string)
            : undefined,
          profileLevelId
        )
      );
      if (exact?.preferredPayloadType !== undefined) return exact.preferredPayloadType;

      const first = matchingMime[0];
      console.warn(
        `[stream] WARNING: no router ${mimeType} codec matches profile-level-id ${profileLevelId}; ` +
          `using the first entry (PT ${first?.preferredPayloadType}, profile-level-id ${
            String(first?.parameters?.["profile-level-id"] ?? "none")
          }). The client may drop the video track.`
      );
      return first?.preferredPayloadType ?? fallback;
    }

    return matchingMime[0]?.preferredPayloadType ?? fallback;
  }

  /**
   * Cleanup all resources for a channel. (REQ-016, REQ-037)
   */
  cleanup(channelId: number): void {
    this.watchdog.stop(channelId);
    this.pendingProcesses.delete(channelId);

    const resources = this.activeStreams.get(channelId);
    if (resources) {
      for (const hook of resources.cleanupHooks ?? []) {
        try { hook(); } catch { /* */ }
      }
      resources.videoProcess?.kill();
      resources.audioProcess?.kill();

      try { resources.streamHandle?.remove(); } catch { /* */ }
      try { resources.audioProducer?.close(); } catch { /* */ }
      try { resources.videoProducer?.close(); } catch { /* */ }
      try { resources.audioTransport?.close(); } catch { /* */ }
      try { resources.videoTransport?.close(); } catch { /* */ }

      if (resources.videoTempFile && existsSync(resources.videoTempFile)) {
        try { unlinkSync(resources.videoTempFile); } catch { /* */ }
      }
      if (resources.audioTempFile && existsSync(resources.audioTempFile)) {
        try { unlinkSync(resources.audioTempFile); } catch { /* */ }
      }

      this.activeStreams.delete(channelId);
    }
  }

  /**
   * Cleanup all channels at once. (REQ-016)
   */
  cleanupAll(): void {
    for (const channelId of this.activeStreams.keys()) {
      this.cleanup(channelId);
    }
    this.sweepOrphanedTempFiles();
  }

  /**
   * Sweep orphaned temp files from crashes or previous sessions. (REQ-037)
   *
   * Files of live streams are protected and young files are left alone: a
   * download that is still in its preparation phase has no active resources
   * yet, and a stop in another channel must not delete it.
   */
  sweepOrphanedTempFiles(): void {
    const protectedPaths = new Set<string>();
    for (const resources of this.activeStreams.values()) {
      if (resources.videoTempFile) protectedPaths.add(resources.videoTempFile);
      if (resources.audioTempFile) protectedPaths.add(resources.audioTempFile);
    }
    sweepOrphanedTempFiles({ protectedPaths, minAgeMs: ORPHAN_MIN_AGE_MS });
  }

  // ---- Watchdog delegation ----

  startWatchdog(channelId: number, options: WatchdogOptions): void {
    this.watchdog.start(channelId, (id) => this.getResources(id), options);
  }

  stopWatchdog(channelId: number): void {
    this.watchdog.stop(channelId);
  }
}
