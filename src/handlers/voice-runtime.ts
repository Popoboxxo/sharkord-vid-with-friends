/**
 * Voice runtime event handlers.
 */
import type { PluginContext } from "@sharkord/plugin-sdk";
import { streamManager, syncController, queueManager } from "../utils/plugin-state";
import { cancelPendingStart } from "../services/streaming";

/**
 * Handle voice:runtime_closed — clean up ALL resources for that channel. (REQ-016)
 */
export const handleVoiceRuntimeClosed = (ctx: Pick<PluginContext, "logger">) => {
  return (event: { channelId?: number } | undefined) => {
    const channelId = event?.channelId;

    if (!channelId) {
      ctx.logger.debug("[lifecycle] voice:runtime_closed fired without channelId");
      return;
    }

    ctx.logger.log(`[lifecycle] Voice runtime closed for channel ${channelId}, cleaning up...`);

    cancelPendingStart(channelId);
    streamManager.cleanup(channelId);
    streamManager.sweepOrphanedTempFiles();
    syncController.cleanupChannel(channelId);
    queueManager.clear(channelId);
  };
};
