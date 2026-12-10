/**
 * Markers: name a position in the running video, list them, jump to one.
 *
 * A jump goes through the existing seek path (SyncController.seek), so it moves
 * the shared pipeline for everyone in the channel, not just the caller.
 */

export type Marker = {
  /** 1-based number for `/vid-jump <n>`. */
  index: number;
  name: string;
  /** Seconds into the video. */
  position: number;
  createdBy: number;
  createdAt: number;
};

export const MARKER_NAME_MAX = 40;

export class MarkerStore {
  private readonly entries = new Map<number, Marker[]>();

  list(channelId: number): Marker[] {
    return this.entries.get(channelId) ?? [];
  }

  get(channelId: number, index: number): Marker | null {
    return this.list(channelId).find((marker) => marker.index === index) ?? null;
  }

  /** Add a marker at `position`; the name is trimmed and capped. */
  add(
    channelId: number,
    name: string,
    position: number,
    createdBy: number,
    createdAt: number = Date.now()
  ): Marker {
    const clean = (name.trim() || "Marker").slice(0, MARKER_NAME_MAX);
    const existing = this.entries.get(channelId) ?? [];
    const marker: Marker = {
      index: existing.length + 1,
      name: clean,
      position: Math.max(0, Math.floor(Number.isFinite(position) ? position : 0)),
      createdBy,
      createdAt,
    };
    existing.push(marker);
    this.entries.set(channelId, existing);
    return marker;
  }

  clear(channelId: number): void {
    this.entries.delete(channelId);
  }
}
