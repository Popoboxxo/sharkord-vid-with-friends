/**
 * VideoStage — the viewer player's state logic.
 *
 * The browser does the decoding, so the states are decided from what the
 * element reports: videoWidth for a picture, the frame counters for progress,
 * and elapsed time for "no picture after the timeout". These tests pin that
 * logic (and the overlay/controls it drives), not the decoder.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import {
  evaluateStage,
  formatPosition,
  NO_IMAGE_TIMEOUT_MS,
  readFrameCount,
  statsLine,
  statusText,
  VideoStage,
} from "../../src/client/video-stage";

afterEach(() => cleanup());

describe("evaluateStage", () => {
  test("reports playing once the element has a width", () => {
    expect(evaluateStage({ videoWidth: 640 }, 3, 0)).toEqual({ status: "playing", frames: 3 });
  });

  test("stays connecting inside the timeout with no width", () => {
    expect(evaluateStage({ videoWidth: 0 }, 0, NO_IMAGE_TIMEOUT_MS - 1).status).toBe("connecting");
  });

  test("reports no-image at the timeout when no frames arrived", () => {
    expect(evaluateStage({ videoWidth: 0 }, 0, NO_IMAGE_TIMEOUT_MS)).toEqual({
      status: "no-image",
      frames: 0,
    });
  });

  test("a picture wins over the timeout", () => {
    expect(evaluateStage({ videoWidth: 1 }, 0, NO_IMAGE_TIMEOUT_MS * 10).status).toBe("playing");
  });

  test("without an element it never claims playing", () => {
    expect(evaluateStage(null, 0, 0).status).toBe("connecting");
  });
});

describe("readFrameCount", () => {
  test("prefers getVideoPlaybackQuality", () => {
    expect(readFrameCount({ getVideoPlaybackQuality: () => ({ totalVideoFrames: 42 }) } as never)).toBe(42);
  });

  test("falls back to the webkit counter", () => {
    expect(readFrameCount({ webkitDecodedFrameCount: 7 } as never)).toBe(7);
  });

  test("is 0 when the browser reports nothing", () => {
    expect(readFrameCount({} as never)).toBe(0);
    expect(readFrameCount(null)).toBe(0);
  });
});

describe("statusText", () => {
  test("no-image names the frame counter", () => {
    expect(statusText({ status: "no-image", frames: 5 })).toContain("keine Frames");
    expect(statusText({ status: "no-image", frames: 5 })).toContain("Frames: 5");
  });

  test("error is plain words", () => {
    expect(statusText({ status: "error", frames: 0, message: "Dekodierfehler" })).toBe(
      "Fehler: Dekodierfehler",
    );
    expect(statusText({ status: "error", frames: 0 })).toBe("Fehler beim Abspielen");
  });

  test("connecting and idle are distinct", () => {
    expect(statusText({ status: "connecting", frames: 0 })).toBe("Verbinde…");
    expect(statusText({ status: "idle", frames: 0 })).toBe("Kein Stream in diesem Kanal.");
  });
});

describe("VideoStage", () => {
  test("the video element is in the DOM as soon as a stream is active", () => {
    render(<VideoStage active src="/plugins/x/stream/1/index.m3u8" />);
    const video = screen.getByTestId("video-element") as HTMLVideoElement;
    expect(video.tagName).toBe("VIDEO");
    expect(video.autoplay).toBe(true);
    expect(video.muted).toBe(false);
  });

  test("shows the connecting overlay while no picture is reported", () => {
    render(<VideoStage active src="/plugins/x/stream/1/index.m3u8" />);
    expect(screen.getByTestId("video-status").textContent).toContain("Verbinde…");
  });

  test("without a stream there is no source and the overlay says so", () => {
    render(<VideoStage active={false} />);
    expect(screen.getByTestId("video-status").textContent).toContain("Kein Stream");
  });

  test("host resume button is hidden unless paused and host", () => {
    const { rerender } = render(<VideoStage active src="/s" paused={false} isHost />);
    expect(screen.getByLabelText("Play").hasAttribute("hidden")).toBe(true);

    rerender(<VideoStage active src="/s" paused isHost={false} />);
    expect(screen.getByLabelText("Play").hasAttribute("hidden")).toBe(true);

    rerender(<VideoStage active src="/s" paused isHost />);
    expect(screen.getByLabelText("Play").hasAttribute("hidden")).toBe(false);
  });

  test("host resume asks the panel to resume", () => {
    let resumed = 0;
    render(<VideoStage active src="/s" paused isHost onResume={() => resumed++} />);
    screen.getByLabelText("Play").click();
    expect(resumed).toBe(1);
  });

  test("a media error is shown in plain words", () => {
    render(<VideoStage active src="/s" />);
    const video = screen.getByTestId("video-element");
    const errorEvent = new Event("error");
    act(() => {
      video.dispatchEvent(errorEvent);
    });
    expect(screen.getByTestId("video-status").textContent).toContain("Fehler");
  });
});

describe("formatPosition", () => {
  test("formats minutes and seconds", () => {
    expect(formatPosition(0)).toBe("0:00");
    expect(formatPosition(12)).toBe("0:12");
    expect(formatPosition(75)).toBe("1:15");
  });

  test("adds hours only when needed", () => {
    expect(formatPosition(3725)).toBe("1:02:05");
  });

  test("never shows a negative position", () => {
    expect(formatPosition(-4)).toBe("0:00");
  });
});

describe("statsLine", () => {
  test("joins size, frame rate and position", () => {
    expect(statsLine({ status: "playing", frames: 120, width: 1920, height: 1080, fps: 60, position: 12 })).toBe(
      "1920x1080 · 60 fps · 0:12",
    );
  });

  test("stays honest with unknown values", () => {
    expect(statsLine({ status: "playing", frames: 0 })).toBe("0x0 · 0 fps · 0:00");
  });
});

describe("stats badge", () => {
  const withPicture = async () => {
    const video = screen.getByTestId("video-element") as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });
    // let the 250 ms sampler pick the values up
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    return video;
  };

  test("shows the numbers in the corner once there is a picture", async () => {
    render(<VideoStage active src="/s" />);
    await withPicture();
    const badge = screen.getByTestId("video-stats");
    expect(badge.textContent).toContain("1920x1080");
  });

  test("stays hidden when the admin switched it off", async () => {
    render(<VideoStage active src="/s" showStats={false} />);
    await withPicture();
    expect(screen.queryByTestId("video-stats")).toBeNull();
  });
});
