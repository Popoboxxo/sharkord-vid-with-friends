/**
 * Native Sharkord v0.0.33 client entry (plugin SDK 2) — sharkord-vid-with-friends.
 *
 * Exports `components` (slot → React component[]). Rendered by the host with NO
 * props; live state comes from the server via callAction("vid:state") and
 * controls call callAction("vid:control", { op }). Uses the shared Sharkord
 * Plugin UI-Kit (teal brand) for a uniform look & feel across all plugins.
 */

import { useEffect, useState } from "react";
import { Badge, Button, Card, IconButton, Panel, List, StatusDot, tokens } from "../ui/kit";
import { callAction, getStore } from "../ui/kit/store";

const ICON = "🎬";

type PlaybackState = {
  nowPlaying: { title: string; duration: number } | null;
  isPaused: boolean;
  volume: number;
  queueCount: number;
  upcoming: string[];
};

const EMPTY: PlaybackState = { nowPlaying: null, isPaused: false, volume: 100, queueCount: 0, upcoming: [] };

/** Poll vid:state on an interval; refresh() lets controls update immediately. */
function usePlayback(pollMs = 3000): [PlaybackState, () => void] {
  const [state, setState] = useState<PlaybackState>(EMPTY);
  const refresh = () => {
    void callAction<PlaybackState>("vid:state").then((s) => {
      if (s) setState({ ...EMPTY, ...s });
    });
  };
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, pollMs);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return [state, refresh];
}

async function control(
  op: "pause" | "resume" | "skip" | "stop" | "volume",
  after: () => void,
  value?: number
) {
  await callAction("vid:control", value == null ? { op } : { op, value });
  after();
}

/** Volume slider: local while dragging, committed to the server on release. */
function VolumeSlider({ volume }: { volume: number }) {
  const [local, setLocal] = useState(volume);
  useEffect(() => setLocal(volume), [volume]);
  const commit = () => void control("volume", () => {}, local);
  return (
    <label
      style={{
        display: "flex",
        alignItems: "center",
        gap: "8px",
        fontSize: tokens.fontSm,
        color: tokens.textMuted,
        marginLeft: "auto",
      }}
    >
      <span aria-hidden="true">🔊</span>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={local}
        aria-label="Playback volume"
        onChange={(e) => setLocal(Number(e.target.value))}
        onMouseUp={commit}
        onTouchEnd={commit}
        onKeyUp={commit}
        style={{ width: "120px", accentColor: tokens.accent }}
      />
      <span style={{ minWidth: "38px", textAlign: "right" }}>{local}%</span>
    </label>
  );
}

/** Ask for a URL and post it as /vid-watch — the same path a typed command takes. */
function startWatchDialog() {
  if (typeof window === "undefined") return;
  const url = window.prompt("YouTube URL or search query:");
  if (!url) return;
  const store = getStore();
  const channelId = store?.getState().selectedChannelId;
  if (store && channelId != null) void store.actions.sendMessage(channelId, `/vid-watch ${url}`);
}

/** TOPBAR_RIGHT — live now-playing + inline controls. */
function NowPlayingBadge() {
  const [s, refresh] = usePlayback();
  const label = s.nowPlaying ? s.nowPlaying.title : "Idle";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: tokens.gap }}>
      <Badge icon={ICON} tone={s.nowPlaying ? "accent" : "muted"}>
        {label}
      </Badge>
      {s.nowPlaying && (
        <>
          <IconButton icon={s.isPaused ? "▶" : "⏸"} title={s.isPaused ? "Resume" : "Pause"} onClick={() => control(s.isPaused ? "resume" : "pause", refresh)} />
          <IconButton icon="⏭" title="Skip" onClick={() => control("skip", refresh)} />
        </>
      )}
    </div>
  );
}

/** HOME_SCREEN — queue overview card. */
function QueueCard() {
  const [s] = usePlayback(5000);
  return (
    <Card title="Vid With Friends" icon={ICON}>
      {s.nowPlaying ? (
        <div style={{ fontSize: tokens.fontMd }}>
          <div style={{ display: "flex", alignItems: "center", gap: tokens.gap }}>
            <StatusDot color={tokens.accent} pulse />
            <strong>{s.nowPlaying.title}</strong>
          </div>
          <p style={{ margin: "6px 0 0 0", fontSize: tokens.fontSm, color: tokens.textMuted }}>
            {s.queueCount > 1 ? `${s.queueCount - 1} more in queue` : "Nothing queued"}
          </p>
        </div>
      ) : (
        <p style={{ margin: 0, fontSize: tokens.fontSm, color: tokens.textMuted }}>
          Join a voice channel and use <code>/vid-watch</code> to start watching together.
        </p>
      )}
    </Card>
  );
}

/** CHAT_ACTIONS — quick watch entry point. */
function WatchButton() {
  return <IconButton icon={ICON} title="Watch a YouTube video together (/vid-watch <url>)" onClick={startWatchDialog} />;
}

/** FULL_SCREEN — queue manager with real playback controls. */
function QueueManager() {
  const [s, refresh] = usePlayback(4000);
  const queued = Math.max(0, s.queueCount - (s.nowPlaying ? 1 : 0));

  return (
    <Panel title="Vid With Friends — Queue" icon={ICON}>
      <Card title={s.nowPlaying ? (s.isPaused ? "Paused" : "Now Playing") : "Idle"}>
        {s.nowPlaying ? (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: tokens.gap, minWidth: 0 }}>
              <StatusDot color={s.isPaused ? "#e0a132" : tokens.accent} pulse={!s.isPaused} />
              <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {s.nowPlaying.title}
              </strong>
              <span style={{ marginLeft: "auto", fontSize: tokens.fontSm, color: tokens.textMuted }}>
                {formatDuration(s.nowPlaying.duration)}
              </span>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "12px", flexWrap: "wrap" }}>
              <Button variant="ghost" onClick={() => control(s.isPaused ? "resume" : "pause", refresh)}>
                {s.isPaused ? "▶ Resume" : "⏸ Pause"}
              </Button>
              <Button variant="ghost" onClick={() => control("skip", refresh)}>
                ⏭ Skip
              </Button>
              <Button variant="danger" onClick={() => control("stop", refresh)}>
                ⏹ Stop
              </Button>
              <VolumeSlider volume={s.volume} />
            </div>
          </>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px", alignItems: "flex-start" }}>
            <span style={{ color: tokens.textMuted }}>
              Nothing playing. Start a video without leaving the chat:
            </span>
            <Button variant="ghost" onClick={startWatchDialog}>
              🎬 Watch a video
            </Button>
            <span style={{ fontSize: tokens.fontSm, color: tokens.textMuted }}>
              Same as typing <code>/vid-watch &lt;url&gt;</code>.
            </span>
          </div>
        )}
      </Card>

      <Card title={`Up Next (${queued})`}>
        <List items={s.upcoming.slice(0, 8).map((t) => <span>{t}</span>)} empty="Queue is empty." />
      </Card>
    </Panel>
  );
}

/** "213" -> "3:33" — duration comes from the queue item, not from playback progress. */
function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const m = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

/**
 * SDK 2 slot ids (PluginSlot enum in @sharkord/shared). Lowercase strings, not
 * the old UPPERCASE constants.
 */
export const components = {
  topbar_right: [NowPlayingBadge],
  home_screen: [QueueCard],
  chat_actions: [WatchButton],
  full_screen: [QueueManager],
};
