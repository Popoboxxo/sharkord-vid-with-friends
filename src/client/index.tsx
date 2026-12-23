/**
 * Native Sharkord v0.0.33 client entry (plugin SDK 2) — sharkord-vid-with-friends.
 *
 * Exports `components` (slot → React component[]). Rendered by the host with NO
 * props; live state comes from the server via callAction("vid:state") and
 * controls call callAction("vid:control", { op }). Uses the shared Sharkord
 * Plugin UI-Kit (teal brand) for a uniform look & feel across all plugins.
 *
 * Control model (Discord activity pattern): the user who started playback is
 * the host and owns the transport controls; everyone else sees the same
 * synchronised state, read-only, with a "Recommend a video" entry point.
 */

import { useEffect, useRef, useState } from "react";
import { Badge, Button, Card, IconButton, Panel, List, StatusDot, tokens } from "../ui/kit";
import { callAction, getStore, PLUGIN_ID, useSharkordState } from "../ui/kit/store";
import { VideoStage } from "./video-stage";

const ICON = "🎬";

/** One shared rule for every menu: the hidden attribute must actually hide. */
const HIDE_WHEN_HIDDEN = "[hidden]{display:none !important}";

type PlaybackState = {
  nowPlaying: { title: string; duration: number } | null;
  isPaused: boolean;
  volume: number;
  queueCount: number;
  upcoming: string[];
  /** Who started the playback; null when nothing runs. */
  hostUserId: number | null;
  /** Seconds into the current video (0 when unknown). */
  position: number;
  /** Length of the current video in seconds (0 when unknown). */
  duration: number;
  /** Whether the server can restart the pipeline at a position. */
  canSeek: boolean;
  /** Show the small stats line in the player corner (admin setting). */
  showStats?: boolean;
};

type ControlOp = "pause" | "resume" | "skip" | "stop" | "volume" | "seek" | "remove";

const EMPTY: PlaybackState = {
  nowPlaying: null,
  isPaused: false,
  volume: 100,
  queueCount: 0,
  upcoming: [],
  hostUserId: null,
  position: 0,
  duration: 0,
  canSeek: false,
  showStats: true,
};

/**
 * One poll for the whole plugin.
 *
 * Every slot used to run its own `vid:state` interval, so the topbar badge and
 * the home card could disagree for a whole polling cycle: the badge already
 * showed the film while the card still said "Idle". They now share one
 * snapshot and one timer.
 */
type PlaybackListener = (state: PlaybackState) => void;
const playbackListeners = new Set<PlaybackListener>();
let sharedPlayback: PlaybackState = EMPTY;
let sharedPollStarted = false;

const normalizePlayback = (s: Partial<PlaybackState>): PlaybackState => {
  const next = { ...EMPTY, ...s } as PlaybackState;
  // duration lives on nowPlaying; normalize it so the scrubber has one source.
  next.duration = s.duration || s.nowPlaying?.duration || 0;
  return next;
};

const publishPlayback = (next: PlaybackState): void => {
  sharedPlayback = next;
  playbackListeners.forEach((listener) => listener(next));
};

/** Refresh the shared snapshot; controls call this to update immediately. */
const refreshPlayback = (): void => {
  void callAction<PlaybackState>("vid:state").then((s) => {
    if (s) publishPlayback(normalizePlayback(s));
  });
};

const startSharedPoll = (pollMs: number): void => {
  if (sharedPollStarted) return;
  sharedPollStarted = true;
  refreshPlayback();
  setInterval(refreshPlayback, pollMs);
};

/** Test hook: drop the shared snapshot so each test starts from a clean slate. */
export function __resetPlaybackStore(): void {
  sharedPlayback = EMPTY;
  playbackListeners.clear();
  sharedPollStarted = false;
}

/** Poll vid:state on a shared interval; refresh() lets controls update immediately. */
function usePlayback(pollMs = 3000): [PlaybackState, () => void] {
  const [state, setState] = useState<PlaybackState>(sharedPlayback);

  // Optimistic local position: between polls the scrubber would otherwise
  // stand still for up to pollMs while the video keeps playing.
  const [, setTick] = useState(0);
  const lastPoll = useRef(Date.now());
  const lastPosition = useRef(0);

  useEffect(() => {
    startSharedPoll(pollMs);
    const listener: PlaybackListener = (next) => {
      lastPosition.current = next.position;
      lastPoll.current = Date.now();
      setState(next);
    };
    playbackListeners.add(listener);
    if (sharedPlayback !== EMPTY) listener(sharedPlayback);
    const ticker = setInterval(() => setTick((t) => t + 1), 1000);
    return () => {
      playbackListeners.delete(listener);
      clearInterval(ticker);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Extrapolate while playing, but never past the known duration.
  let position = lastPosition.current;
  if (state.nowPlaying && !state.isPaused) {
    position += (Date.now() - lastPoll.current) / 1000;
    if (state.duration > 0) position = Math.min(state.duration, position);
  }

  return [{ ...state, position }, refreshPlayback];
}

async function control(op: ControlOp, after: () => void, value?: number) {
  await callAction("vid:control", value == null ? { op } : { op, value });
  after();
}

/** "213" -> "3:33" (media-player convention: m:ss, hours only when needed). */
function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return h > 0 ? `${h}:${mm}:${String(sec).padStart(2, "0")}` : `${mm}:${String(sec).padStart(2, "0")}`;
}

/** "3:33 of 5:00" — the spoken form of the scrubber value. */
export function seekValueText(position: number, duration: number): string {
  return `${formatTime(position)} of ${formatTime(duration)}`;
}

/** Keep the duration the server gave us, formatting stays here. */
function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  return formatTime(seconds);
}

/** Inline watch form — replaces the native prompt() dialog. */
function WatchForm({ compact }: { compact?: boolean }) {
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const canSubmit = query.trim().length > 0;
  const submit = () => {
    const value = query.trim();
    if (!value) return;
    const store = getStore();
    const channelId = store?.getState().selectedChannelId;
    if (!store || channelId == null) {
      setError("Join a voice channel first, then add a video.");
      return;
    }
    setError("");
    void store.actions.sendMessage(channelId, `/vid-watch ${value}`);
    setQuery("");
  };
  return (
    <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="YouTube URL or search query"
        aria-label="YouTube URL or search query"
        style={{ flex: compact ? "none" : 1, minWidth: "180px", padding: "6px 10px", borderRadius: tokens.radiusButton, border: `1px solid ${tokens.border}`, background: "none", color: tokens.text }}
      />
      <Button variant="primary" disabled={!canSubmit} title={canSubmit ? "Add video to the queue" : "Enter a YouTube URL or search query first"} ariaLabel={canSubmit ? "Add video to the queue" : "Add video (enter a query first)"} onClick={submit}>
        Add video
      </Button>
      {error ? <span role="alert" style={{ fontSize: tokens.fontSm, color: tokens.danger }}>{error}</span> : null}
    </div>
  );
}

/** Host pill: who owns the controls right now. */
function HostBadge({ hostUserId }: { hostUserId: number | null }) {
  const users = useSharkordState((s) => s.users, []);
  const ownUserId = useSharkordState((s) => s.ownUserId, undefined);
  if (hostUserId == null) return null;

  const user = users.find((u) => (u.id ?? u.userId) === hostUserId);
  // Host stores differ in the field name for a display name; never show a bare id.
  const displayName = user?.username ?? (user as { name?: string } | undefined)?.name;
  const name = hostUserId === ownUserId ? "you" : (displayName ?? `user ${hostUserId}`);
  return (
    <span
      data-testid="host-badge"
      style={{
        padding: "2px 8px",
        borderRadius: tokens.radiusBadge,
        backgroundColor: tokens.accentTint,
        border: `1px solid ${tokens.accentBorder}`,
        color: tokens.text,
        fontSize: tokens.fontSm,
        whiteSpace: "nowrap",
      }}
    >
      Host · {name}
    </span>
  );
}

/** Volume slider + mute; remembers the last non-zero level locally. */
function VolumeControl({ volume, disabled }: { volume: number; disabled: boolean }) {
  const [local, setLocal] = useState(volume);
  const [lastAudible, setLastAudible] = useState(volume > 0 ? volume : 75);
  useEffect(() => setLocal(volume), [volume]);
  useEffect(() => {
    if (local > 0) setLastAudible(local);
  }, [local]);

  const muted = local === 0;
  const commit = (value: number) => void control("volume", () => {}, value);

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
      <button
        type="button"
        aria-label={muted ? "Unmute" : "Mute"}
        aria-pressed={muted}
        disabled={disabled}
        onClick={() => {
          const next = muted ? lastAudible : 0;
          setLocal(next);
          commit(next);
        }}
        style={{
          background: "none",
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusButton,
          color: tokens.text,
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.5 : 1,
          padding: "4px 8px",
          fontSize: tokens.fontLg,
          lineHeight: 1,
        }}
      >
        {muted ? "🔇" : "🔊"}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={local}
        disabled={disabled}
        aria-label="Playback volume"
        onChange={(e) => setLocal(Number(e.target.value))}
        onMouseUp={() => commit(local)}
        onTouchEnd={() => commit(local)}
        onKeyUp={() => commit(local)}
        style={{ width: "110px", accentColor: tokens.accent }}
      />
      <span style={{ minWidth: "38px", textAlign: "right", fontSize: tokens.fontSm, color: tokens.textMuted }}>
        {local}%
      </span>
    </div>
  );
}

/** Seek scrubber: a real range input with a spoken value. */
function SeekBar({
  position,
  duration,
  disabled,
  onSeek,
}: {
  position: number;
  duration: number;
  disabled: boolean;
  onSeek: (seconds: number) => void;
}) {
  const [local, setLocal] = useState(position);
  const dragging = useRef(false);
  useEffect(() => {
    if (!dragging.current) setLocal(position);
  }, [position]);

  const max = duration > 0 ? duration : Math.max(1, Math.ceil(position));
  const value = Math.min(max, Math.max(0, local));

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "10px" }}>
      <span aria-hidden="true" style={{ fontSize: tokens.fontSm, color: tokens.textMuted, minWidth: "36px", textAlign: "right" }}>
        {formatTime(value)}
      </span>
      <input
        type="range"
        min={0}
        max={max}
        step={1}
        value={value}
        disabled={disabled}
        aria-label="Seek"
        aria-valuetext={seekValueText(value, duration)}
        onChange={(e) => {
          dragging.current = true;
          setLocal(Number(e.target.value));
        }}
        onMouseUp={(e) => {
          dragging.current = false;
          onSeek(Number((e.target as HTMLInputElement).value));
        }}
        onTouchEnd={(e) => {
          dragging.current = false;
          onSeek(Number((e.target as HTMLInputElement).value));
        }}
        onKeyUp={(e) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
            dragging.current = false;
            onSeek(Number((e.target as HTMLInputElement).value));
          }
        }}
        style={{ flex: 1, accentColor: tokens.accent, opacity: disabled ? 0.5 : 1 }}
      />
      <span aria-hidden="true" style={{ fontSize: tokens.fontSm, color: tokens.textMuted, minWidth: "36px" }}>
        {formatTime(duration)}
      </span>
    </div>
  );
}

/** Overflow menu (⋯): secondary/destructive actions, closed by default via `hidden`. */
function OverflowMenu({
  items,
}: {
  items: Array<{ label: string; onSelect: () => void; danger?: boolean }>;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  return (
    <div ref={rootRef} style={{ position: "relative" }}>
      <style>{HIDE_WHEN_HIDDEN}</style>
      <button
        type="button"
        aria-label="More playback actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          background: "none",
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusButton,
          color: tokens.text,
          cursor: "pointer",
          padding: "4px 10px",
          fontSize: tokens.fontLg,
          lineHeight: 1,
        }}
      >
        ⋯
      </button>
      <div
        role="menu"
        aria-label="Playback actions"
        hidden={!open}
        style={{
          position: "absolute",
          right: 0,
          top: "calc(100% + 4px)",
          zIndex: 10,
          minWidth: "150px",
          display: "flex",
          flexDirection: "column",
          padding: "4px",
          gap: "2px",
          backgroundColor: "#1b1f24",
          border: `1px solid ${tokens.border}`,
          borderRadius: tokens.radiusCard,
          boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
        }}
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              item.onSelect();
            }}
            style={{
              textAlign: "left",
              background: "none",
              border: "none",
              borderRadius: tokens.radiusButton,
              color: item.danger ? tokens.danger : tokens.text,
              cursor: "pointer",
              padding: "6px 10px",
              fontSize: tokens.fontMd,
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The one control surface shared by the panel and (reduced) the topbar. */
function PlayerControls({
  state,
  isHost,
  refresh,
}: {
  state: PlaybackState;
  isHost: boolean;
  refresh: () => void;
}) {
  const playing = state.nowPlaying !== null;
  const canSeek = isHost && state.canSeek && playing;
  const duration = state.duration || state.nowPlaying?.duration || 0;

  const seekTo = (seconds: number) => {
    // The displayed position is interpolated between polls (20 → 20.001), so
    // arrow-key seeks must round: the control payload is a whole-second value.
    const whole = Math.round(seconds);
    const target = duration > 0 ? Math.min(duration, Math.max(0, whole)) : Math.max(0, whole);
    void control("seek", refresh, target);
  };

  // Keyboard shortcuts on the whole control surface. TAB is never intercepted.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!isHost || !playing) return;
    const isRange = (e.target as HTMLElement).tagName === "INPUT";
    if (e.key === "m" || e.key === "M") {
      e.preventDefault();
      void control("volume", refresh, state.volume === 0 ? 75 : 0);
    } else if (e.key === " " && !isRange) {
      e.preventDefault();
      void control(state.isPaused ? "resume" : "pause", refresh);
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !isRange) {
      // The range input handles its own arrows (and commits on keyup).
      e.preventDefault();
      seekTo(state.position + (e.key === "ArrowRight" ? 5 : -5));
    }
  };

  if (!playing) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
        <span style={{ color: tokens.textMuted, fontSize: tokens.fontSm }}>Nothing playing in this channel.</span>
        <WatchForm />
      </div>
    );
  }

  return (
    <div onKeyDown={onKeyDown} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: tokens.gap, minWidth: 0, flexWrap: "wrap" }}>
        <StatusDot color={state.isPaused ? "#e0a132" : tokens.accent} pulse={!state.isPaused} />
        <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {state.nowPlaying?.title}
        </strong>
        <HostBadge hostUserId={state.hostUserId} />
        <span style={{ marginLeft: "auto", fontSize: tokens.fontSm, color: tokens.textMuted }}>
          {formatDuration(duration)}
        </span>
      </div>

      <SeekBar position={state.position} duration={duration} disabled={!canSeek} onSeek={seekTo} />

      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        {/* Exactly one primary action. */}
        <Button
          variant="primary"
          disabled={!isHost}
          title={isHost ? (state.isPaused ? "Resume playback" : "Pause playback") : "Only the host can control playback"}
          ariaLabel={state.isPaused ? "Resume playback" : "Pause playback"}
          onClick={() => void control(state.isPaused ? "resume" : "pause", refresh)}
        >
          {state.isPaused ? "▶ Play" : "⏸ Pause"}
        </Button>

        {isHost ? (
          <OverflowMenu
            items={[
              { label: "⏭ Skip", onSelect: () => void control("skip", refresh) },
              {
                label: "⏹ Stop",
                danger: true,
                onSelect: () => {
                  if (typeof window !== "undefined" && !window.confirm("Stop playback for everyone in this channel?")) return;
                  void control("stop", refresh);
                },
              },
            ]}
          />
        ) : (
          <WatchForm />
        )}

        <div style={{ marginLeft: "auto" }}>
          <VolumeControl volume={state.volume} disabled={!isHost} />
        </div>
      </div>

      {!isHost && (
        <span style={{ fontSize: tokens.fontSm, color: tokens.textFaint }}>
          Only the host can control playback. You can still watch in sync.
        </span>
      )}
    </div>
  );
}

/** TOPBAR_RIGHT — live now-playing + the same role-aware controls, compact. */
function NowPlayingBadge() {
  const [s, refresh] = usePlayback();
  const ownUserId = useSharkordState((st) => st.ownUserId, undefined);
  const isHost = s.hostUserId != null && s.hostUserId === ownUserId;
  const label = s.nowPlaying ? s.nowPlaying.title : "Idle";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: tokens.gap }}>
      <Badge icon={ICON} tone={s.nowPlaying ? "accent" : "muted"}>
        {label}
      </Badge>
      {s.nowPlaying && (
        <>
          <IconButton
            icon={s.isPaused ? "▶" : "⏸"}
            title={s.isPaused ? "Resume" : "Pause"}
            disabled={!isHost}
            onClick={() => void control(s.isPaused ? "resume" : "pause", refresh)}
          />
          <IconButton
            icon="⏭"
            title="Skip"
            disabled={!isHost}
            onClick={() => void control("skip", refresh)}
          />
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
  return <WatchForm compact />;
}

/** FULL_SCREEN — the player panel: the stage, controls, queue. */
function QueueManager() {
  const [s, refresh] = usePlayback(4000);
  const ownUserId = useSharkordState((st) => st.ownUserId, undefined);
  const isHost = s.hostUserId != null && s.hostUserId === ownUserId;
  const queued = Math.max(0, s.queueCount - (s.nowPlaying ? 1 : 0));
  // The stage plays the HLS copy the server serves for this channel (see
  // video-stage.tsx for why a <video> is fed a URL and not a MediaStreamTrack).
  const channelId = useSharkordState((st) => st.currentVoiceChannelId, undefined);
  const stageActive = s.nowPlaying !== null && channelId != null;
  const stageSrc = channelId != null ? `/plugins/${PLUGIN_ID}/stream/${channelId}/index.m3u8` : undefined;

  return (
    <Panel title="Vid With Friends — Queue" icon={ICON}>
      <Card title={s.nowPlaying ? (s.isPaused ? "Paused" : "Now Playing") : "Idle"}>
        <VideoStage
          active={stageActive}
          src={stageSrc}
          paused={s.isPaused}
          isHost={isHost}
          showStats={s.showStats !== false}
          onResume={() => void control("resume", refresh)}
        />
        <PlayerControls state={s} isHost={isHost} refresh={refresh} />
      </Card>

      <Card title={`Up Next (${queued})`}>
        {s.upcoming.length === 0 ? (
          <p style={{ margin: 0, fontSize: tokens.fontSm, color: tokens.textMuted }}>Queue is empty.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            {s.upcoming.slice(0, 8).map((t, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t}</span>
                {isHost && (
                  <button
                    type="button"
                    aria-label={`Remove ${t} from the queue`}
                    title="Remove from queue"
                    disabled={!isHost}
                    onClick={() => void control("remove", refresh, i + 2)}
                    style={{ background: "none", border: `1px solid ${tokens.border}`, borderRadius: tokens.radiusButton, color: tokens.danger, cursor: "pointer", padding: "4px 8px", fontSize: tokens.fontSm }}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </Panel>
  );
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
