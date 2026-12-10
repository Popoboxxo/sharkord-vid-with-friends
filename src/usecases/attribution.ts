/**
 * Wer hat pausiert? Remember the user behind a control action and announce it
 * once.
 *
 * Repeat presses of the same action by the same user stay silent ("kein Spam
 * bei wiederholtem Pause"); a real state change (pause -> resume -> pause)
 * produces a line again.
 */

export type ControlAction = "pause" | "resume" | "skip";

export type ControlAttribution = {
  action: ControlAction;
  userId: number;
  /** Epoch ms of the announcement. */
  at: number;
};

const LABELS: Record<ControlAction, string> = {
  pause: "Pausiert",
  resume: "Fortgesetzt",
  skip: "Übersprungen",
};

/** `Pausiert von X` / `Fortgesetzt von X` / `Übersprungen von X`. */
export const attributionLine = (action: ControlAction, name: string): string =>
  `${LABELS[action]} von ${name}`;

export class AttributionTracker {
  private readonly entries = new Map<number, ControlAttribution>();

  get(channelId: number): ControlAttribution | null {
    return this.entries.get(channelId) ?? null;
  }

  clear(channelId: number): void {
    this.entries.delete(channelId);
  }

  /**
   * Record the action and return the line to post, or null when it is a repeat
   * of the last action by the same user and should stay silent.
   */
  attribute(
    channelId: number,
    action: ControlAction,
    userId: number,
    name: string,
    at: number = Date.now()
  ): string | null {
    const previous = this.entries.get(channelId);
    this.entries.set(channelId, { action, userId, at });
    if (previous && previous.action === action && previous.userId === userId) return null;
    return attributionLine(action, name);
  }
}
