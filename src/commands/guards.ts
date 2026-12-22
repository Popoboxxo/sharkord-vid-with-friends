/**
 * Shared command guards.
 *
 * The UI enforces host-only controls (server/index.ts); slash commands must
 * enforce the same rule, otherwise any listener could skip/stop/pause what the
 * host started.
 */
import type { TInvokerContext } from "@sharkord/plugin-sdk";
import type { SyncController } from "../sync/sync-controller";

/** Returns an error message when the invoker is not the playback host, else null. */
export const hostOnlyError = (
  syncController: SyncController,
  invoker: TInvokerContext,
  channelId: number
): string | null => {
  const host = syncController.getHostUserId(channelId);
  if (host === null) return null;
  if (host === invoker.userId) return null;
  return "Only the host (whoever started playback) can control playback.";
};
