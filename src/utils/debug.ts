/**
 * Debug logging utilities.
 *
 * Migration note (SDK 2): the plugin used to gate diagnostics behind its own
 * `debugMode` setting. The host now owns the filtering: `ctx.logger.debug()`
 * always reaches the host logger (apps/server/src/plugins/plugin-logger.ts
 * writes every debug call into the per-plugin ring buffer + console), so the
 * plugin setting was removed and diagnostics go through `logger.debug`
 * unconditionally. Stale `debugMode` values in the host DB are ignored.
 */
import type { PluginContext } from "./settings";

/**
 * Log a diagnostic message through the SDK-2 debug channel.
 */
export const debugLog = (ctx: PluginContext, prefix: string, ...messages: unknown[]): void => {
  ctx.logger.debug(`[DEBUG] ${prefix}`, ...messages);
};

/**
 * Format plugin settings for diagnostic output with visual separation (REQ-026-A).
 */
export const debugLogFormattedSettings = (
  ctx: PluginContext,
  effective: {
    videoBitrateKbps: number;
    audioBitrateKbps: number;
    defaultVolume: number;
    syncMode: string;
    fullDownloadMode: boolean;
  }
): void => {
  ctx.logger.debug(
    `\n${"═".repeat(70)}\n` +
    `║ 🎬 PLUGIN SETTINGS (Debug Output)\n` +
    `${"═".repeat(70)}\n` +
    `║ 🎥 Video Bitrate:        ${effective.videoBitrateKbps} kbps\n` +
    `║ 🔊 Audio Bitrate:        ${effective.audioBitrateKbps} kbps\n` +
    `║ 🔉 Volume:               ${effective.defaultVolume}%\n` +
    `║ 🔄 Sync Mode:            ${effective.syncMode === "server" ? "Server-Side RTP" : "Client-Sync (Hybrid)"}\n` +
    `║ ⬇️  Full Download Mode:    ${effective.fullDownloadMode ? "ON (wait for complete download)" : "OFF (progressive start)"}\n` +
    `${"═".repeat(70)}\n`
  );
};
