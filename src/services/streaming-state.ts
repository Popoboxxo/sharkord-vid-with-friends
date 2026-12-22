/**
 * Per-channel streaming state for adaptive delay and mode tracking.
 */

export const DEFAULT_PROGRESSIVE_AUDIO_DELAY_MS = 650;

// REQ-043-B: libx264 re-encode initialization takes ~600ms.
export const DEFAULT_FULL_DOWNLOAD_AUDIO_DELAY_MS = 600;

// Copy mode has no encoder initialization: both pipelines start within one
// packet interval, so only a small cushion is needed. Using the transcode
// constant here made audio ~0.5s late in copy mode.
export const DEFAULT_COPY_AUDIO_DELAY_MS = 60;

export const MIN_AUDIO_DELAY_MS = 0;
// 1800 ms war zu klein: im Betrieb gemessene Versätze lagen bei 5-7 s (Video
// startet, sobald 10 MB gepuffert sind; Audio wartet auf den Download-Abschluss).
// Mit einer Obergrenze von 1,8 s konnte die Regelung solche Versätze nie
// ausgleichen - der Ton blieb dauerhaft hinter dem Bild.
export const MAX_AUDIO_DELAY_MS = 8000;

// Drift adaptation constants
export const DRIFT_ADAPT_WINDOW_SECONDS = 25;
export const DRIFT_SAMPLE_MIN_COUNT = 8;
// Below this the measurement is noise; adapting anyway would ratchet the delay.
export const DRIFT_ADAPT_MIN_MS = 40;
export const DRIFT_ADAPT_GAIN = 0.5;
export const DRIFT_PAIR_MAX_AGE_MS = 1200;
export const MAX_DELAY_STEP_PER_STREAM_MS = 220;
// Die erste Korrektur darf springen: 220 ms Schritte pro Stream bräuchten für
// 7 s rund 32 Streams. Danach wird wieder fein nachgeregelt.
export const FIRST_CORRECTION_MAX_STEP_MS = 3000;

// Live re-sync: when the measured audio lag exceeds this during playback, the
// pipeline is restarted at the current position with a corrected delay.
export const SYNC_RESYNC_THRESHOLD_MS = 900;
export const SYNC_RESYNC_COOLDOWN_MS = 30_000;

// REQ-050: Track last mode per channel to reset adaptive delay on mode switch
export const adaptiveAudioDelayMsByChannel = new Map<number, number>();
export const lastStreamModeMsByChannel = new Map<number, boolean>();

import { clampNumber } from "../utils/settings";

/**
 * Base delay for a fresh stream. Full-download mode has no drift adaptation,
 * so the starting value has to match the pipeline: libx264 needs ~600ms to
 * emit its first frame, a copied bitstream does not.
 */
export const getDefaultAudioDelayMs = (
  fullDownloadMode: boolean,
  pipelineMode: "copy" | "transcode" = "transcode"
): number => {
  if (fullDownloadMode) {
    return pipelineMode === "copy"
      ? DEFAULT_COPY_AUDIO_DELAY_MS
      : DEFAULT_FULL_DOWNLOAD_AUDIO_DELAY_MS;
  }
  return DEFAULT_PROGRESSIVE_AUDIO_DELAY_MS;
};

export const getAdaptiveAudioDelayMs = (
  channelId: number,
  fullDownloadMode: boolean,
  pipelineMode: "copy" | "transcode" = "transcode"
): number => {
  if (fullDownloadMode) return getDefaultAudioDelayMs(true, pipelineMode);
  const storedDelay = adaptiveAudioDelayMsByChannel.get(channelId);
  if (typeof storedDelay === "number" && Number.isFinite(storedDelay)) {
    return clampNumber(Math.round(storedDelay), MIN_AUDIO_DELAY_MS, MAX_AUDIO_DELAY_MS);
  }
  return DEFAULT_PROGRESSIVE_AUDIO_DELAY_MS;
};

export const computeTrimmedAverageMs = (samples: number[]): number => {
  if (samples.length === 0) return 0;
  if (samples.length < 5) {
    return samples.reduce((sum, value) => sum + value, 0) / samples.length;
  }

  const sorted = [...samples].sort((a, b) => a - b);
  const trimCount = Math.floor(sorted.length * 0.2);
  const trimmed = sorted.slice(trimCount, sorted.length - trimCount);
  if (trimmed.length === 0) {
    return sorted.reduce((sum, value) => sum + value, 0) / sorted.length;
  }
  return trimmed.reduce((sum, value) => sum + value, 0) / trimmed.length;
};
