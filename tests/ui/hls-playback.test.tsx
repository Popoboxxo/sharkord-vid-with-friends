/**
 * HLS strategy selection + stage wiring.
 *
 * The real hls.js cannot decode under bun test (no Media Source Extensions in
 * happy-dom), so these tests pin the decision logic and the lifecycle with a
 * fake hls.js: which path is chosen, that attachMedia/loadSource get the real
 * element and URL, that events reach the stage state, and that destroy() runs
 * exactly on cleanup and on a source change.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import {
  chooseStrategy,
  describeHlsError,
  type HlsApi,
  type HlsEventData,
  type HlsInstance,
} from "../../src/client/hls-playback";
import { statusText, VideoStage } from "../../src/client/video-stage";

afterEach(() => cleanup());

/** A hls.js stand-in that records the lifecycle calls and lets tests emit events. */
function fakeHls(supported: boolean) {
  const calls: string[] = [];
  const instances: Array<{
    attached: HTMLVideoElement[];
    sources: string[];
    listeners: Map<string, (event: string, data: HlsEventData) => void>;
    destroyed: number;
  }> = [];

  const api: HlsApi = {
    isSupported: () => supported,
    Events: { ERROR: "hlsError", MANIFEST_PARSED: "hlsManifestParsed" },
    create: (): HlsInstance => {
      calls.push("create");
      const record = {
        attached: [] as HTMLVideoElement[],
        sources: [] as string[],
        listeners: new Map<string, (event: string, data: HlsEventData) => void>(),
        destroyed: 0,
      };
      instances.push(record);
      return {
        attachMedia: (video) => {
          calls.push("attachMedia");
          record.attached.push(video);
        },
        loadSource: (src) => {
          calls.push(`loadSource:${src}`);
          record.sources.push(src);
        },
        destroy: () => {
          calls.push("destroy");
          record.destroyed++;
        },
        on: (event, listener) => {
          calls.push(`on:${event}`);
          record.listeners.set(event, listener);
        },
      };
    },
  };

  const emit = (index: number, event: string, data: HlsEventData) => {
    instances[index]?.listeners.get(event)?.(event, data);
  };

  return { api, calls, instances, emit };
}

/** hls.js absent entirely: the Safari/native path. */
const noHls: HlsApi = {
  isSupported: () => false,
  Events: { ERROR: "hlsError", MANIFEST_PARSED: "hlsManifestParsed" },
  create: () => {
    throw new Error("create() must not be called without support");
  },
};

describe("chooseStrategy", () => {
  test("uses hls.js when the module supports it", () => {
    expect(chooseStrategy({ isSupported: () => true }, "/s/index.m3u8")).toBe("hls.js");
  });

  test("falls back to the native element when hls.js is not supported", () => {
    expect(chooseStrategy({ isSupported: () => false }, "/s/index.m3u8")).toBe("native");
  });

  test("a missing hls.js module still leaves the native path", () => {
    expect(chooseStrategy(null, "/s/index.m3u8")).toBe("native");
  });

  test("no source means nothing to play", () => {
    expect(chooseStrategy({ isSupported: () => true }, undefined)).toBe("none");
    expect(chooseStrategy(null, undefined)).toBe("none");
  });
});

describe("describeHlsError", () => {
  test("names a known cause instead of a bare code", () => {
    expect(describeHlsError({ type: "networkError", details: "manifestLoadError" })).toContain(
      "Playlist nicht erreichbar",
    );
  });

  test("keeps unknown details visible and marks fatal errors", () => {
    const text = describeHlsError({ type: "otherError", details: "internalException", fatal: true });
    expect(text).toContain("internalException");
    expect(text).toContain("otherError");
    expect(text).toContain("fatal");
  });

  test("includes the reason when hls.js gives one", () => {
    expect(describeHlsError({ details: "fragLoadError", reason: "timeout" })).toContain("timeout");
  });

  test("never returns an empty string", () => {
    expect(describeHlsError({}).length).toBeGreaterThan(0);
  });
});

describe("VideoStage with hls.js", () => {
  test("attaches hls.js to the element and loads the playlist", () => {
    const { api, instances } = fakeHls(true);
    render(<VideoStage active src="/plugins/x/stream/7/index.m3u8" hls={api} />);

    expect(instances).toHaveLength(1);
    expect(instances[0].attached[0]).toBe(screen.getByTestId("video-element") as HTMLVideoElement);
    expect(instances[0].sources).toEqual(["/plugins/x/stream/7/index.m3u8"]);
    // The element itself is not given the playlist: hls.js feeds it a MediaSource.
    expect((screen.getByTestId("video-element") as HTMLVideoElement).getAttribute("src")).toBeNull();
  });

  test("subscribes to ERROR and MANIFEST_PARSED before loading", () => {
    const { api, calls } = fakeHls(true);
    render(<VideoStage active src="/s" hls={api} />);
    expect(calls).toContain("on:hlsError");
    expect(calls).toContain("on:hlsManifestParsed");
    expect(calls.indexOf("attachMedia")).toBeLessThan(calls.indexOf("loadSource:/s"));
  });

  test("a fatal hls.js error becomes the error state with its cause", () => {
    const { api, emit } = fakeHls(true);
    render(<VideoStage active src="/s" hls={api} />);
    act(() => emit(0, "hlsError", { type: "networkError", details: "manifestLoadError", fatal: true }));

    const overlay = screen.getByTestId("video-status").textContent ?? "";
    expect(overlay).toContain("Fehler");
    expect(overlay).toContain("Playlist nicht erreichbar");
  });

  test("a non-fatal hls.js error does not replace the state", () => {
    const { api, emit } = fakeHls(true);
    render(<VideoStage active src="/s" hls={api} />);
    act(() => emit(0, "hlsError", { type: "networkError", details: "fragLoadError", fatal: false }));
    expect(screen.getByTestId("video-status").textContent).not.toContain("Fehler");
  });

  test("MANIFEST_PARSED keeps the state at connecting (playlist understood)", () => {
    const { api, emit } = fakeHls(true);
    render(<VideoStage active src="/s" hls={api} />);
    act(() => emit(0, "hlsManifestParsed", {}));
    expect(screen.getByTestId("video-status").textContent).toContain("Verbinde…");
  });

  test("destroy() runs on unmount", () => {
    const { api, instances } = fakeHls(true);
    const { unmount } = render(<VideoStage active src="/s" hls={api} />);
    expect(instances[0].destroyed).toBe(0);
    unmount();
    expect(instances[0].destroyed).toBe(1);
  });

  test("a source change destroys the old instance and builds a new one", () => {
    const { api, instances } = fakeHls(true);
    const { rerender } = render(<VideoStage active src="/plugins/x/stream/1/index.m3u8" hls={api} />);
    expect(instances).toHaveLength(1);

    rerender(<VideoStage active src="/plugins/x/stream/2/index.m3u8" hls={api} />);
    expect(instances).toHaveLength(2);
    expect(instances[0].destroyed).toBe(1);
    expect(instances[1].sources).toEqual(["/plugins/x/stream/2/index.m3u8"]);
    expect(instances[1].destroyed).toBe(0);
  });

  test("going inactive destroys the instance too", () => {
    const { api, instances } = fakeHls(true);
    const { rerender } = render(<VideoStage active src="/s" hls={api} />);
    rerender(<VideoStage active={false} src="/s" hls={api} />);
    expect(instances[0].destroyed).toBe(1);
  });
});

describe("VideoStage without hls.js (Safari path)", () => {
  test("sets the playlist as the element source and never creates an instance", () => {
    render(<VideoStage active src="/plugins/x/stream/7/index.m3u8" hls={noHls} />);
    const video = screen.getByTestId("video-element") as HTMLVideoElement;
    expect(video.getAttribute("src")).toBe("/plugins/x/stream/7/index.m3u8");
  });

  test("cleanup removes the source again", () => {
    const { unmount } = render(<VideoStage active src="/s" hls={noHls} />);
    const video = screen.getByTestId("video-element") as HTMLVideoElement;
    unmount();
    expect(video.getAttribute("src")).toBeNull();
  });
});

describe("statusText with a cause", () => {
  test("no-image appends the cause to the frame counter", () => {
    const text = statusText({ status: "no-image", frames: 3, message: "hls.js ist aktiv, aber der Decoder liefert keine Bilder" });
    expect(text).toContain("Frames: 3");
    expect(text).toContain("hls.js ist aktiv");
  });
});
