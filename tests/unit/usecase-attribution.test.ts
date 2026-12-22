/**
 * Use case 2: Wer hat pausiert?
 *
 * The attribution remembers the user behind pause/resume/skip and produces one
 * short line. Repeated pause by the same user stays silent.
 */
import { describe, it, expect } from "bun:test";
import { AttributionTracker, attributionLine } from "../../src/usecases/attribution";

describe("Wer hat pausiert?: attribution", () => {
  it("names the user who paused", () => {
    const tracker = new AttributionTracker();
    expect(tracker.attribute(1, "pause", 7, "Anna")).toBe("Pausiert von Anna");
    expect(tracker.get(1)).toMatchObject({ action: "pause", userId: 7 });
  });

  it("stays silent on a repeated pause by the same user", () => {
    const tracker = new AttributionTracker();
    expect(tracker.attribute(1, "pause", 7, "Anna")).toBe("Pausiert von Anna");
    expect(tracker.attribute(1, "pause", 7, "Anna")).toBeNull();
    expect(tracker.attribute(1, "pause", 7, "Anna")).toBeNull();
  });

  it("announces again after a real state change", () => {
    const tracker = new AttributionTracker();
    tracker.attribute(1, "pause", 7, "Anna");
    expect(tracker.attribute(1, "resume", 7, "Anna")).toBe("Fortgesetzt von Anna");
    expect(tracker.attribute(1, "pause", 7, "Anna")).toBe("Pausiert von Anna");
  });

  it("announces a different user even for the same action", () => {
    const tracker = new AttributionTracker();
    tracker.attribute(1, "pause", 7, "Anna");
    expect(tracker.attribute(1, "pause", 8, "Ben")).toBe("Pausiert von Ben");
  });

  it("keeps channels apart", () => {
    const tracker = new AttributionTracker();
    tracker.attribute(1, "pause", 7, "Anna");
    expect(tracker.attribute(2, "pause", 7, "Anna")).toBe("Pausiert von Anna");
  });

  it("labels skip too", () => {
    const tracker = new AttributionTracker();
    expect(tracker.attribute(1, "skip", 7, "Anna")).toBe("Übersprungen von Anna");
    expect(attributionLine("resume", "Ben")).toBe("Fortgesetzt von Ben");
  });
});
