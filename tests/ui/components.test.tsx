/**
 * Slot components — NowPlayingBadge, QueueCard, WatchButton, QueueManager.
 *
 * Renders the real components from src/client/index.tsx against a mock host
 * store, asserting they reflect vid:state and drive vid:control / sendMessage.
 */

import { afterEach, beforeEach, describe, expect, mock as bunMock, test } from "bun:test";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { components, __resetPlaybackStore } from "../../src/client/index";
import { installMockStore, type MockStore } from "./mock-store";

const [NowPlayingBadge] = components.topbar_right;
const [QueueCard] = components.home_screen;
const [WatchButton] = components.chat_actions;
const [QueueManager] = components.full_screen;

const PLAYING = {
  nowPlaying: { title: "Never Gonna Give You Up", duration: 213 },
  isPaused: false,
  volume: 100,
  queueCount: 3,
  upcoming: ["Song B", "Song C"],
  // Role model: user 1 started playback and therefore owns the controls.
  hostUserId: 1,
  position: 0,
  duration: 213,
  canSeek: true,
};

let mock: MockStore;
beforeEach(() => {
  // The playback snapshot is shared across slots now; start every test clean.
  __resetPlaybackStore();
  // ownUserId 1 = the host in PLAYING, so the control tests exercise the host view.
  mock = installMockStore({ selectedChannelId: 5, ownUserId: 1 });
});
afterEach(() => mock.uninstall());

/**
 * Flush the mount-time vid:state poll + React re-render.
 *
 * Two microtask ticks were enough on an idle machine but not under load: the
 * poll chains resolve over a macrotask there, so the keyboard tests saw a
 * surface that had not rendered its controls yet (flaky under the full suite).
 */
async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
  });
}

describe("NowPlayingBadge (topbar_right)", () => {
  test("shows Idle when nothing is playing", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, nowPlaying: null }));
    render(<NowPlayingBadge />);
    await flush();
    expect(screen.getByText("Idle")).toBeDefined();
  });

  test("shows the track title and pause/skip controls when playing", async () => {
    mock.onAction("vid:state", () => PLAYING);
    render(<NowPlayingBadge />);
    await flush();
    expect(screen.getByText("Never Gonna Give You Up")).toBeDefined();
    expect(screen.getByTitle("Pause")).toBeDefined();
    expect(screen.getByTitle("Skip")).toBeDefined();
  });

  test("pause button dispatches vid:control { op: pause }", async () => {
    mock.onAction("vid:state", () => PLAYING);
    mock.onAction("vid:control", () => undefined);
    render(<NowPlayingBadge />);
    await flush();
    await act(async () => screen.getByTitle("Pause").click());
    const control = mock.actionCalls.find((c) => c.name === "vid:control");
    expect(control?.payload).toEqual({ op: "pause" });
  });
});

describe("QueueCard (home_screen)", () => {
  test("prompts to use /vid-watch when idle", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, nowPlaying: null }));
    render(<QueueCard />);
    await flush();
    expect(screen.getByText("/vid-watch")).toBeDefined();
  });

  test("shows now-playing title and remaining-in-queue count", async () => {
    mock.onAction("vid:state", () => PLAYING);
    render(<QueueCard />);
    await flush();
    expect(screen.getByText("Never Gonna Give You Up")).toBeDefined();
    expect(screen.getByText("2 more in queue")).toBeDefined();
  });
});

describe("WatchButton (chat_actions)", () => {
  test("sends /vid-watch <url> via the inline form", async () => {
    render(<WatchButton />);
    const input = screen.getByLabelText("YouTube URL or search query");
    await act(async () => fireEvent.change(input, { target: { value: "https://youtu.be/abc" } }));
    await act(async () => screen.getByRole("button", { name: /Add video/ }).click());
    expect(mock.sentMessages).toEqual([{ channelId: 5, content: "/vid-watch https://youtu.be/abc" }]);
  });

  test("submit stays disabled until a query is entered", async () => {
    render(<WatchButton />);
    expect((screen.getByRole("button", { name: /Add video/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(mock.sentMessages).toEqual([]);
  });
});

describe("QueueManager (full_screen)", () => {
  test("lists upcoming tracks and renders Stop control when playing", async () => {
    mock.onAction("vid:state", () => PLAYING);
    render(<QueueManager />);
    await flush();
    expect(screen.getByText("Song B")).toBeDefined();
    expect(screen.getByText("Song C")).toBeDefined();
    // Stop is a secondary action: it lives in the overflow menu, opened via ⋯.
    await act(async () => screen.getByLabelText("More playback actions").click());
    expect(screen.getByText(/Stop/)).toBeDefined();
  });

  test("stop button dispatches vid:control { op: stop }", async () => {
    mock.onAction("vid:state", () => PLAYING);
    mock.onAction("vid:control", () => undefined);
    // Stop is destructive: the UI asks first (window.confirm).
    const origConfirm = window.confirm;
    window.confirm = bunMock(() => true);
    try {
      render(<QueueManager />);
      await flush();
      await act(async () => screen.getByLabelText("More playback actions").click());
      await act(async () => screen.getByText(/Stop/).click());
      const control = mock.actionCalls.find((c) => c.name === "vid:control");
      expect(control?.payload).toEqual({ op: "stop" });
    } finally {
      window.confirm = origConfirm;
    }
  });

  test("host can remove an upcoming track via vid:control { op: remove }", async () => {
    mock.onAction("vid:state", () => PLAYING);
    mock.onAction("vid:control", () => undefined);
    render(<QueueManager />);
    await flush();
    await act(async () => screen.getByLabelText("Remove Song B from the queue").click());
    expect(mock.actionCalls.find((c) => c.name === "vid:control")?.payload).toEqual({ op: "remove", value: 2 });
  });

  test("shows empty-queue message when idle", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, nowPlaying: null, queueCount: 0, upcoming: [] }));
    render(<QueueManager />);
    await flush();
    expect(screen.getByText("Queue is empty.")).toBeDefined();
  });
});

describe("QueueManager (full_screen) — control surface", () => {
  test("overflow menu is closed initially (hidden attribute + real hiding)", async () => {
    mock.onAction("vid:state", () => PLAYING);
    const { container } = render(<QueueManager />);
    await flush();

    const trigger = screen.getByLabelText("More playback actions");
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    const menu = screen.getByRole("menu", { hidden: true });
    expect(menu.hasAttribute("hidden")).toBe(true);
    // `display:flex` on the class must not defeat [hidden].
    expect(menu.getAttribute("style")).toContain("display: flex");
    expect(container.querySelector("style")?.textContent).toContain("[hidden]{display:none");
  });

  test("overflow menu toggles open/closed and closes on Escape", async () => {
    mock.onAction("vid:state", () => PLAYING);
    render(<QueueManager />);
    await flush();

    await act(async () => screen.getByLabelText("More playback actions").click());
    expect(screen.getByLabelText("More playback actions").getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu");
    expect(menu.hasAttribute("hidden")).toBe(false);
    expect(screen.getAllByRole("menuitem").length).toBe(2);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(screen.getByRole("menu", { hidden: true }).hasAttribute("hidden")).toBe(true);
  });

  test("renders the host pill with the host's name", async () => {
    mock.setState({ users: [{ id: 1, username: "alice" }], ownUserId: 99 });
    mock.onAction("vid:state", () => PLAYING);
    render(<QueueManager />);
    await flush();

    expect(screen.getByTestId("host-badge").textContent).toContain("Host · alice");
  });

  test("seek scrubber exposes aria-valuetext as 'm:ss of m:ss'", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, position: 65, duration: 300 }));
    render(<QueueManager />);
    await flush();

    const seek = screen.getByLabelText("Seek") as HTMLInputElement;
    expect(seek.type).toBe("range");
    expect(seek.getAttribute("aria-valuetext")).toBe("1:05 of 5:00");
    // Times are shown left and right of the scrubber ("5:00" also appears as
    // the header duration, so this only asserts presence, not uniqueness).
    expect(screen.getAllByText("1:05").length).toBeGreaterThan(0);
    expect(screen.getAllByText("5:00").length).toBeGreaterThan(0);
  });

  test("seek scrubbing dispatches vid:control { op: seek, value }", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, position: 10, duration: 213 }));
    mock.onAction("vid:control", () => undefined);
    render(<QueueManager />);
    await flush();

    const seek = screen.getByLabelText("Seek") as HTMLInputElement;
    await act(async () => {
      fireEvent.change(seek, { target: { value: "120" } });
      fireEvent.mouseUp(seek);
    });

    const control = mock.actionCalls.find((c) => c.name === "vid:control");
    expect(control?.payload).toEqual({ op: "seek", value: 120 });
  });

  test("the primary action is a single Pause/Play button", async () => {
    mock.onAction("vid:state", () => PLAYING);
    render(<QueueManager />);
    await flush();

    expect(screen.getByRole("button", { name: /Pause/ })).toBeDefined();
    // No second primary transport button while playing.
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
  });

  test("overlay play button is hidden while playing", async () => {
    mock.onAction("vid:state", () => PLAYING);
    render(<QueueManager />);
    await flush();

    expect(screen.getByLabelText("Play").hasAttribute("hidden")).toBe(true);
  });

  test("overlay play button is shown while paused", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, isPaused: true }));
    render(<QueueManager />);
    await flush();

    expect(screen.getByLabelText("Play").hasAttribute("hidden")).toBe(false);
  });

  test("mute button is aria-pressed and remembers the last audible volume", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, volume: 60 }));
    mock.onAction("vid:control", () => undefined);
    render(<QueueManager />);
    await flush();

    const mute = () => screen.getByRole("button", { name: /Mute/ });
    expect(mute().getAttribute("aria-pressed")).toBe("false");

    await act(async () => mute().click());
    expect(mock.actionCalls.at(-1)?.payload).toEqual({ op: "volume", value: 0 });

    // Unmute goes back to 60, not to 100.
    await act(async () => screen.getByRole("button", { name: /Unmute/ }).click());
    expect(mock.actionCalls.at(-1)?.payload).toEqual({ op: "volume", value: 60 });
  });

  test("non-host sees the state but no active controls", async () => {
    mock = { ...mock, ...installMockStore({ selectedChannelId: 5, ownUserId: 2 }) };
    mock.onAction("vid:state", () => PLAYING);
    render(<QueueManager />);
    await flush();

    expect(screen.getByText("Never Gonna Give You Up")).toBeDefined();
    // Primary + volume are disabled, the menu is not offered at all.
    expect((screen.getByRole("button", { name: /Pause/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Playback volume") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("Seek") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByLabelText("More playback actions")).toBeNull();
    // Instead: a way to participate by recommending a video via the inline form.
    expect(screen.getByRole("button", { name: /Add video/ })).toBeDefined();
  });

  test("non-host inline form posts /vid-watch to the selected channel", async () => {
    mock = { ...mock, ...installMockStore({ selectedChannelId: 5, ownUserId: 2 }) };
    mock.onAction("vid:state", () => PLAYING);
    render(<QueueManager />);
    await flush();
    const input = screen.getByLabelText("YouTube URL or search query");
    await act(async () => fireEvent.change(input, { target: { value: "https://youtu.be/xyz" } }));
    await act(async () => screen.getByRole("button", { name: /Add video/ }).click());
    expect(mock.sentMessages).toEqual([{ channelId: 5, content: "/vid-watch https://youtu.be/xyz" }]);
  });

  test("Space toggles pause for the host but TAB is never intercepted", async () => {
    mock.onAction("vid:state", () => PLAYING);
    mock.onAction("vid:control", () => undefined);
    render(<QueueManager />);
    await flush();

    const pause = screen.getByRole("button", { name: /Pause/ });
    await act(async () => {
      fireEvent.keyDown(pause, { key: " " });
    });
    expect(mock.actionCalls.find((c) => c.name === "vid:control")?.payload).toEqual({ op: "pause" });

    const tabEvent = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    pause.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(false);
  });

  test("ArrowRight seeks +5s for the host", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, position: 20, duration: 213 }));
    mock.onAction("vid:control", () => undefined);
    render(<QueueManager />);
    await flush();

    const title = await screen.findByText("Never Gonna Give You Up");
    await act(async () => {
      fireEvent.keyDown(title, { key: "ArrowRight" });
    });
    expect(mock.actionCalls.find((c) => c.name === "vid:control")?.payload).toEqual({ op: "seek", value: 25 });
  });

  test("ArrowRight rounds an interpolated position before seeking", async () => {
    // The surface interpolates the position between polls (20 → 20.001): a
    // seek payload must stay whole seconds, not carry float noise.
    mock.onAction("vid:state", () => ({ ...PLAYING, position: 20.001, duration: 213 }));
    mock.onAction("vid:control", () => undefined);
    render(<QueueManager />);
    await flush();

    const title = await screen.findByText("Never Gonna Give You Up");
    await act(async () => {
      fireEvent.keyDown(title, { key: "ArrowRight" });
    });
    expect(mock.actionCalls.find((c) => c.name === "vid:control")?.payload).toEqual({ op: "seek", value: 25 });
  });

  test("idle state is one line plus a 'Watch a video' CTA", async () => {
    mock.onAction("vid:state", () => ({ ...PLAYING, nowPlaying: null, hostUserId: null, position: 0 }));
    render(<QueueManager />);
    await flush();

    expect(screen.getByText("Nothing playing in this channel.")).toBeDefined();
    expect(screen.getByRole("button", { name: /Add video/ })).toBeDefined();
    expect(screen.getByLabelText("YouTube URL or search query")).toBeDefined();
    // No empty scrubber/control row when nothing runs.
    expect(screen.queryByLabelText("Seek")).toBeNull();
  });
});
