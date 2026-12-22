/**
 * User-facing failure notification for /vid-watch.
 *
 * `/vid-watch` answers immediately and resolves the video in the background;
 * a failure used to end up in the log only. The SDK 2 `ctx.messages.send`
 * posts a plugin message into the channel the command came from (HTML is
 * sanitized by the host, so the text is escaped here).
 */

export type MessageSender = {
  send: (
    channelId: number,
    content: string,
    options?: Record<string, unknown>
  ) => Promise<unknown>;
};

export type FailureInvoker = {
  channelId?: number;
  messageId?: number;
  parentMessageId?: number;
};

export const escapeHtml = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Post "could not start <label>: <reason>" as a reply to the command. */
export const notifyPlaybackFailure = async (options: {
  messages?: MessageSender;
  invoker: FailureInvoker;
  label: string;
  reason: string;
  logger?: { error: (...args: unknown[]) => void };
}): Promise<boolean> => {
  const { messages, invoker, label, reason, logger } = options;
  const channelId = invoker.channelId;
  if (!messages || typeof channelId !== "number") return false;

  const sendOptions: Record<string, unknown> = { previews: false };
  if (invoker.parentMessageId != null) sendOptions.parentMessageId = invoker.parentMessageId;
  else if (invoker.messageId != null) sendOptions.replyToMessageId = invoker.messageId;

  const content =
    `❌ <b>${escapeHtml(label)}</b> konnte nicht gestartet werden: ${escapeHtml(reason)}`;

  try {
    await messages.send(channelId, content, sendOptions);
    return true;
  } catch (err) {
    logger?.error("[watch] Could not send failure message:", err);
    return false;
  }
};
