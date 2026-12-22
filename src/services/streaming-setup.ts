/**
 * Mediasoup transport and producer setup for a stream.
 *
 * The video producer's `profile-level-id` is derived from what will actually
 * be sent over RTP: in copy mode the source bitstream (probed with ffprobe on
 * the downloaded temp file), in transcode mode the libx264 baseline target.
 */
import path from "path";
import type { PluginContext } from "../utils/settings";
import type { VideoCodecSource, VideoPipelineMode } from "../types/stream";
import { profileLevelId, profileLevelIdForMode } from "../stream/h264-profile";
import { probeVideoProfile } from "../stream/h264-probe";
import { VIDEO_CODEC_PARAMS } from "../utils/constants";

/** Default PT for H.264 when the router offers no H.264 entry at all. */
const VIDEO_FALLBACK_PAYLOAD_TYPE = 96;

type RouterCodecLike = {
  mimeType?: string;
  preferredPayloadType?: number;
  parameters?: Record<string, unknown>;
};

/**
 * Pick the H.264 payload type offered by the router for a given declaration.
 *
 * Routers list several H.264 entries that differ only by `profile-level-id`.
 * Prefer the entry matching our declaration; otherwise use the first H.264
 * entry and warn with both values, because a silent mismatch is exactly what
 * produces an attached-but-black video track on the client.
 */
export const pickH264PayloadType = (
  router: unknown,
  profileLevelIdValue: string,
  loggers: { warn?: (...messages: unknown[]) => void } = {}
): number => {
  const codecs: RouterCodecLike[] =
    ((router as { rtpCapabilities?: { codecs?: RouterCodecLike[] } })?.rtpCapabilities?.codecs) ?? [];
  const h264 = codecs.filter((codec) => codec.mimeType?.toLowerCase() === "video/h264");
  if (h264.length === 0) return VIDEO_FALLBACK_PAYLOAD_TYPE;

  const declared = profileLevelIdValue.toLowerCase();
  const match = h264.find((codec) => {
    const offered = codec.parameters?.["profile-level-id"];
    return typeof offered === "string" && offered.toLowerCase() === declared;
  });
  if (match?.preferredPayloadType !== undefined) return match.preferredPayloadType;

  const first = h264[0];
  loggers.warn?.(
    `[stream] WARNING: no router video/H264 codec matches profile-level-id ${profileLevelIdValue}; ` +
      `using the first entry (PT ${first?.preferredPayloadType}, profile-level-id ${
        String(first?.parameters?.["profile-level-id"] ?? "none")
      }). The client may drop the video track.`
  );
  return first?.preferredPayloadType ?? VIDEO_FALLBACK_PAYLOAD_TYPE;
};

/**
 * Whether the router offers an H264 codec entry for this profile-level-id.
 *
 * `pickH264PayloadType` falls back to the first entry when nothing matches,
 * which makes the producer declare a profile the bitstream does not have.
 * Callers use this to switch copy mode to transcode instead of declaring a lie.
 */
export const routerHasH264Profile = (router: unknown, profileLevelIdValue: string): boolean => {
  const codecs: RouterCodecLike[] =
    ((router as { rtpCapabilities?: { codecs?: RouterCodecLike[] } })?.rtpCapabilities?.codecs) ?? [];
  const declared = profileLevelIdValue.toLowerCase();
  return codecs.some(
    (codec) =>
      codec.mimeType?.toLowerCase() === "video/h264" &&
      typeof codec.parameters?.["profile-level-id"] === "string" &&
      String(codec.parameters?.["profile-level-id"]).toLowerCase() === declared
  );
};

/**
 * Probe the source video and decide what the producer declares.
 *
 * Both modes need the probe: copy declares the source SPS as-is, transcode
 * needs the source resolution because libx264's baseline output level follows
 * it (360p→3.0, 720p→3.1, 1080p→4.0) and a wrong level is as invisible-broken
 * as a wrong profile. A failed probe falls back to High 4.0 and is logged.
 */
export const resolveVideoCodecSource = async (
  inputPath: string | undefined,
  mode: VideoPipelineMode,
  loggers: {
    log?: (...m: unknown[]) => void;
    debug?: (...m: unknown[]) => void;
    error?: (...m: unknown[]) => void;
  } = {}
): Promise<VideoCodecSource> => {
  const probed = inputPath ? await probeVideoProfile(inputPath, loggers) : null;

  if (!probed) {
    loggers.log?.(
      `[stream] WARNING: could not probe video profile from ${
        inputPath ? path.basename(inputPath) : "input"
      }; declaring fallback profile-level-id ${profileLevelIdForMode(mode, undefined)}`
    );
    return { mode, probed: false };
  }

  const declared = profileLevelIdForMode(mode, probed);
  loggers.log?.(
    `[stream] Probed source video: profile=${probed.profile ?? "?"}, level=${
      probed.level ?? "?"
    }, ${probed.width ?? "?"}x${probed.height ?? "?"} → ${mode} declares profile-level-id ${declared}`
  );
  return { mode, profile: probed.profile, level: probed.level, width: probed.width, height: probed.height, probed: true };
};

/** Build the full H.264 codec parameters for the video producer. */
export const buildVideoCodecParams = (source: VideoCodecSource): {
  "packetization-mode": number;
  "level-asymmetry-allowed": number;
  "profile-level-id": string;
} => ({
  ...VIDEO_CODEC_PARAMS,
  "profile-level-id": profileLevelIdForMode(source.mode ?? "transcode", {
    profile: source.profile,
    level: source.level,
    width: source.width,
    height: source.height,
  }),
});

export async function createMediasoupProducers(
  ctx: PluginContext,
  channelId: number,
  router: unknown,
  ip: string,
  announcedAddress: string | undefined,
  videoCodec: VideoCodecSource = {}
): Promise<{
  audioTransport: unknown;
  videoTransport: unknown;
  audioProducer: unknown;
  videoProducer: unknown;
  rtpTargetHost: string;
  videoProfileLevelId: string;
}> {
  const transportOptions = {
    listenIp: { ip, announcedIp: announcedAddress },
    rtcpMux: true,
    comedia: true,
    enableSrtp: false,
  };

  ctx.logger.debug(`[stream:${channelId}] Creating Mediasoup transports on ${ip}...`);

  const audioTransport = await (router as any).createPlainTransport(transportOptions);
  const videoTransport = await (router as any).createPlainTransport(transportOptions);

  ctx.logger.log(`[stream:${channelId}] Audio transport created (port ${audioTransport.tuple?.localPort})`);
  ctx.logger.log(`[stream:${channelId}] Video transport created (port ${videoTransport.tuple?.localPort})`);

  const videoParams = buildVideoCodecParams(videoCodec);
  const videoPayloadType = pickH264PayloadType(router, videoParams["profile-level-id"], {
    warn: (...m) => ctx.logger.error(...m),
  });

  const audioProducer = await audioTransport.produce({
    kind: "audio",
    rtpParameters: {
      codecs: [
        {
          mimeType: "audio/opus",
          payloadType: 111,
          clockRate: 48000,
          channels: 2,
          parameters: {
            minptime: 10,
            useinbandfec: 1,
          },
          rtcpFeedback: [],
        },
      ],
      encodings: [{ ssrc: Math.floor(Math.random() * 1_000_000_000) + 1 }],
    },
  });

  const videoProducer = await videoTransport.produce({
    kind: "video",
    rtpParameters: {
      codecs: [
        {
          mimeType: "video/H264",
          payloadType: videoPayloadType,
          clockRate: 90000,
          parameters: videoParams,
          rtcpFeedback: [
            { type: "nack" },
            { type: "nack", parameter: "pli" },
            { type: "ccm", parameter: "fir" },
          ],
        },
      ],
      encodings: [{ ssrc: Math.floor(Math.random() * 1_000_000_000) + 1 }],
    },
  });

  ctx.logger.log(`[stream:${channelId}] Audio producer created (SSRC: ${audioProducer.rtpParameters?.encodings?.[0]?.ssrc})`);
  ctx.logger.log(
    `[stream:${channelId}] Video producer created (SSRC: ${videoProducer.rtpParameters?.encodings?.[0]?.ssrc}, ` +
      `profile-level-id: ${videoParams["profile-level-id"]}, PT: ${videoPayloadType})`
  );

  const rtpTargetHost = ip === "0.0.0.0" ? "127.0.0.1" : ip;

  return {
    audioTransport,
    videoTransport,
    audioProducer,
    videoProducer,
    rtpTargetHost,
    videoProfileLevelId: videoParams["profile-level-id"],
  };
}
