/**
 * Plugin settings resolution, validation and logging.
 *
 * The context type is derived from the REAL SDK 2 types (Sharkord v0.0.33)
 * wherever the host provides them; only the v1 leftovers that no longer exist
 * (`settings.get`) stay optional so the code still compiles against a host
 * that does not implement them.
 */

import type {
  PluginContext as SharkordPluginContext,
  TCommandArg,
  TInvokerContext,
} from "@sharkord/plugin-sdk";

import { DEFAULT_SETTINGS, PLUGIN_NAME } from "./constants";

// ---- Types ----

/** Command registration shape shared by every command module. */
export type PluginCommandDefinition<TArgs = void> = {
  name: string;
  description?: string;
  args?: TCommandArg[];
  executes: (invoker: TInvokerContext, args: TArgs) => Promise<unknown>;
};

/**
 * The logging surface this plugin codes against: the SDK-2 `logger` namespace.
 * `ctx.log` / `ctx.debug` / `ctx.error` are deprecated aliases of the same
 * functions (packages/plugin-sdk/src/index.ts) and are intentionally not part
 * of this type anymore.
 */
export type PluginLogger = SharkordPluginContext["logger"];

export type PluginContext = Pick<
  SharkordPluginContext,
  "logger" | "events" | "voice" | "settings" | "dataPath" | "http"
> & {
  commands: {
    // Method syntax on purpose: TS compares method parameters bivariantly, so
    // both the SDK's contract-bound register (args: unknown) and the command
    // modules' generic register (args: TArgs) stay assignable.
    register<TArgs = void>(command: PluginCommandDefinition<TArgs>): void;
  };
};

/**
 * Video pipeline mode: `transcode` re-encodes with libx264 (baseline), `copy`
 * forwards the source H.264 untouched. The producer's declared
 * `profile-level-id` is coupled to this (see src/stream/h264-profile.ts).
 */
export type VideoPipelineMode = "copy" | "transcode";

export type EffectivePluginSettings = {
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  defaultVolume: number;
  fullDownloadMode: boolean;
  videoPipelineMode: VideoPipelineMode;
  lowLatency: boolean;
  /** YouTube cookies from the plugin settings (secret field), may be empty. */
  youtubeCookies: string;
  ffmpegPath: string;
};

export type EffectiveSettingsSnapshot = {
  videoBitrate: number;
  audioBitrate: number;
  defaultVolume: number;
  fullDownloadMode: boolean;
  videoPipelineMode: VideoPipelineMode;
  lowLatency: boolean;
  /** YouTube cookies for yt-dlp, entered in the plugin settings (secret). */
  youtubeCookies: string;
  ffmpegPath: string;
};

// ---- State ----

export let settingsAccessor: { get: (key: string) => unknown } | null = null;
export let runtimeSettingsOverrides: Partial<EffectiveSettingsSnapshot> = {};

export function setSettingsAccessor(accessor: typeof settingsAccessor): void {
  settingsAccessor = accessor;
}

export function setRuntimeSettingsOverrides(overrides: Partial<EffectiveSettingsSnapshot>): void {
  runtimeSettingsOverrides = overrides;
}

// ---- Helpers ----

export const clampNumber = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export const parseBooleanSetting = (value: unknown, fallback: boolean): boolean => {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "off", ""].includes(normalized)) return false;
  }
  return fallback;
};

export const getSettingValue = <T = unknown>(ctx: PluginContext, key: string): T | undefined => {
  try {
    if (settingsAccessor?.get) {
      const value = settingsAccessor.get(key);
      if (value !== undefined) return value as T;
    }
  } catch {
    // ignore accessor read failure and fallback to the host settings store
  }

  return undefined;
};

export const extractRuntimeSettingOverrides = (eventPayload: unknown): Partial<EffectiveSettingsSnapshot> => {
  if (!eventPayload || typeof eventPayload !== "object") return {};

  const payload = eventPayload as Record<string, unknown>;
  const override: Partial<EffectiveSettingsSnapshot> = {};

  // SDK 2 emits `setting:set` with exactly { key, value }.
  const applyKeyValue = (key: string, value: unknown): void => {
    if (key === "videoBitrate") {
      const n = Number(value);
      if (Number.isFinite(n)) override.videoBitrate = clampNumber(n, 1000, 12000);
    }
    if (key === "audioBitrate") {
      const n = Number(value);
      if (Number.isFinite(n)) override.audioBitrate = clampNumber(n, 64, 320);
    }
    if (key === "defaultVolume") {
      const n = Number(value);
      if (Number.isFinite(n)) override.defaultVolume = clampNumber(n, 0, 100);
    }
    if (key === "fullDownloadMode") {
      override.fullDownloadMode = parseBooleanSetting(value, false);
    }
    if (key === "videoPipelineMode") {
      override.videoPipelineMode = value === "copy" ? "copy" : "transcode";
    }
    if (key === "lowLatency") {
      override.lowLatency = parseBooleanSetting(value, false);
    }
    if (key === "youtubeCookies") {
      override.youtubeCookies = String(value ?? "");
    }
    if (key === "ffmpegPath") {
      override.ffmpegPath = String(value ?? "");
    }
  };

  if (typeof payload.key === "string" && "value" in payload) {
    applyKeyValue(payload.key, payload.value);
  }

  if (payload.settings && typeof payload.settings === "object") {
    const settingsObj = payload.settings as Record<string, unknown>;
    for (const [key, value] of Object.entries(settingsObj)) {
      applyKeyValue(key, value);
    }
  }

  return override;
};

export const resolveEffectiveSettings = (ctx: PluginContext): EffectivePluginSettings => {
  const rawVideoBitrate = Number(getSettingValue(ctx, "videoBitrate"));
  const rawAudioBitrate = Number(getSettingValue(ctx, "audioBitrate"));
  const rawDefaultVolume = Number(getSettingValue(ctx, "defaultVolume"));
  const rawFullDownloadMode = getSettingValue(ctx, "fullDownloadMode");

  const resolvedVideoBitrate = runtimeSettingsOverrides.videoBitrate ?? rawVideoBitrate;
  const resolvedAudioBitrate = runtimeSettingsOverrides.audioBitrate ?? rawAudioBitrate;
  const resolvedDefaultVolume = runtimeSettingsOverrides.defaultVolume ?? rawDefaultVolume;
  const resolvedFullDownloadMode = runtimeSettingsOverrides.fullDownloadMode ?? rawFullDownloadMode;
  const rawVideoPipelineMode = getSettingValue(ctx, "videoPipelineMode");
  const resolvedVideoPipelineMode =
    runtimeSettingsOverrides.videoPipelineMode ??
    (rawVideoPipelineMode === "copy" ? "copy" : "transcode");
  const rawLowLatency = getSettingValue(ctx, "lowLatency");
  const resolvedLowLatency = runtimeSettingsOverrides.lowLatency ?? rawLowLatency;
  const rawYoutubeCookies = getSettingValue(ctx, "youtubeCookies");
  const resolvedYoutubeCookies = runtimeSettingsOverrides.youtubeCookies ?? rawYoutubeCookies;
  const rawFfmpegPath = getSettingValue(ctx, "ffmpegPath");
  const resolvedFfmpegPath = runtimeSettingsOverrides.ffmpegPath ?? rawFfmpegPath;

  const videoBitrateKbps = Number.isFinite(resolvedVideoBitrate)
    ? clampNumber(Number(resolvedVideoBitrate), 1000, 12000)
    : DEFAULT_SETTINGS.BITRATE_VIDEO;
  const audioBitrateKbps = Number.isFinite(resolvedAudioBitrate)
    ? clampNumber(Number(resolvedAudioBitrate), 64, 320)
    : DEFAULT_SETTINGS.BITRATE_AUDIO;
  const defaultVolume = Number.isFinite(resolvedDefaultVolume)
    ? clampNumber(Number(resolvedDefaultVolume), 0, 100)
    : DEFAULT_SETTINGS.DEFAULT_VOLUME;

  const fullDownloadMode = parseBooleanSetting(resolvedFullDownloadMode, false);

  return {
    videoBitrateKbps,
    audioBitrateKbps,
    defaultVolume,
    fullDownloadMode,
    videoPipelineMode: resolvedVideoPipelineMode,
    lowLatency: parseBooleanSetting(resolvedLowLatency, false),
    youtubeCookies: typeof resolvedYoutubeCookies === "string" ? resolvedYoutubeCookies : "",
    ffmpegPath: typeof resolvedFfmpegPath === "string" ? resolvedFfmpegPath : "",
  };
};

export const toSettingsSnapshot = (effective: EffectivePluginSettings): EffectiveSettingsSnapshot => ({
  videoBitrate: effective.videoBitrateKbps,
  audioBitrate: effective.audioBitrateKbps,
  defaultVolume: effective.defaultVolume,
  fullDownloadMode: effective.fullDownloadMode,
  videoPipelineMode: effective.videoPipelineMode,
  lowLatency: effective.lowLatency,
  youtubeCookies: effective.youtubeCookies,
  ffmpegPath: effective.ffmpegPath,
});

export const diffSettingsSnapshot = (
  previous: EffectiveSettingsSnapshot,
  current: EffectiveSettingsSnapshot
): Array<{ key: keyof EffectiveSettingsSnapshot; from: EffectiveSettingsSnapshot[keyof EffectiveSettingsSnapshot]; to: EffectiveSettingsSnapshot[keyof EffectiveSettingsSnapshot] }> => {
  const keys: Array<keyof EffectiveSettingsSnapshot> = [
    "videoBitrate",
    "audioBitrate",
    "defaultVolume",
    "fullDownloadMode",
    "videoPipelineMode",
    "lowLatency",
  ];

  const changes: Array<{ key: keyof EffectiveSettingsSnapshot; from: EffectiveSettingsSnapshot[keyof EffectiveSettingsSnapshot]; to: EffectiveSettingsSnapshot[keyof EffectiveSettingsSnapshot] }> = [];
  for (const key of keys) {
    if (previous[key] !== current[key]) {
      changes.push({ key, from: previous[key], to: current[key] });
    }
  }
  return changes;
};

export const logSettingsSnapshot = (
  ctx: PluginContext,
  trigger: string,
  eventPayload?: unknown,
  previousSnapshot?: EffectiveSettingsSnapshot
): EffectiveSettingsSnapshot => {
  const effective = resolveEffectiveSettings(ctx);
  const currentSnapshot = toSettingsSnapshot(effective);
  const changes = previousSnapshot ? diffSettingsSnapshot(previousSnapshot, currentSnapshot) : [];
  const structured = {
    trigger,
    timestamp: new Date().toISOString(),
    eventPayload,
    changedCount: changes.length,
    changed: changes,
    settings: currentSnapshot,
  };

  ctx.logger.log(`[${PLUGIN_NAME}] [Settings] (${trigger})`, JSON.stringify(structured));
  ctx.logger.log(
    `[${PLUGIN_NAME}] [Settings:Readable]`,
    `video=${effective.videoBitrateKbps}kbps | audio=${effective.audioBitrateKbps}kbps | volume=${effective.defaultVolume}% | fullDownloadMode=${effective.fullDownloadMode} | videoPipelineMode=${effective.videoPipelineMode} | lowLatency=${effective.lowLatency}`
  );

  if (changes.length > 0) {
    const diffReadable = changes.map((entry) => `${entry.key}: ${String(entry.from)} -> ${String(entry.to)}`).join(" | ");
    ctx.logger.log(`[${PLUGIN_NAME}] [Settings:Changed]`, diffReadable);
  }

  return currentSnapshot;
};
