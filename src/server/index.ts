/**
 * Sharkord server entry (SDK 2, Sharkord v0.0.33) — sharkord-vid-with-friends.
 *
 * The host loader `await import()`s this module and requires named exports:
 * `onLoad` (mandatory), `onUnload` and `onUpgrade` (both optional). There is no
 * default export and no PluginConfig factory; metadata (name, version, logo)
 * comes from the manifest.json written by scripts/build.ts.
 *
 * The heavy lifting (queue, streaming, commands, settings) lives in
 * ../plugin-lifecycle; this module adapts it to the SDK-2 entry shape and
 * registers the actions the client UI calls through
 * `window.__SHARKORD_STORE__.actions.executePluginAction(pluginId, name, payload)`.
 *
 * Roles (Discord pattern): whoever started playback is the host and keeps the
 * transport controls; everyone else gets a read-only snapshot plus a
 * "recommend a video" affordance in the UI.
 */

import { clearCookies, readCookiesStatus, saveCookies } from "../services/ytdlp-cookies";
import type { IncomingMessage, ServerResponse } from "http";
import type { PluginContext, TInvokerContext } from "@sharkord/plugin-sdk";

import { onLoad as baseOnLoad, onUnload as baseOnUnload } from "../plugin-lifecycle";
import { getSettingValue } from "../utils/settings";
import { queueManager, streamManager, syncController } from "../utils/plugin-state";
import { getHlsEntry, serveHlsFile, writeFallbackPlaylist } from "../stream/hls-serving";

/** Snapshot consumed by the client UI (topbar badge + queue card/panel). */
let pluginCtx: PluginContext | null = null;

/** Whether the viewer wants the corner stats line (admin setting, default on). */
const showStatsSetting = (): boolean =>
  pluginCtx ? safeSetting(() => getSettingValue<boolean>(pluginCtx!, "showPlayerStats"), true) : true;

/**
 * Read one setting without ever throwing.
 *
 * The host accessor can throw (unknown key after a downgrade, a settings store
 * that is not ready yet). A snapshot built from it must survive that: an
 * exception here would reject `vid:state`, the UI's poll would get nothing and
 * the panel would go blank instead of just losing one stat line.
 */
const safeSetting = <T>(read: () => T | undefined, fallback: T): T => {
  try {
    return read() ?? fallback;
  } catch {
    return fallback;
  }
};

function snapshot(channelId: number) {
  const state = queueManager.getState(channelId);
  const nowPlaying = state.current
    ? { title: state.current.title, duration: state.current.duration }
    : null;
  const position = syncController.getPosition(channelId);
  return {
    channelId,
    nowPlaying,
    isPaused: syncController.isPaused(channelId),
    volume: syncController.getVolume(channelId),
    queueCount: state.size,
    upcoming: state.upcoming.slice(0, 8).map((i) => i.title),
    // Role model: null while nothing runs, so the UI can derive "am I the host?".
    hostUserId: nowPlaying ? syncController.getHostUserId(channelId) : null,
    // Seconds into the current video; 0 when unknown.
    position: nowPlaying && Number.isFinite(position) && position > 0 ? Math.round(position * 10) / 10 : 0,
    duration: nowPlaying?.duration ?? 0,
    canSeek: syncController.canSeek(),
    // Whether the viewer wants the small stats line in the player corner.
    showStats: showStatsSetting(),
  };
}

/** Controls are host-only; the host is whoever started the playback. */
function isHost(invoker: TInvokerContext, channelId: number): boolean {
  const host = syncController.getHostUserId(channelId);
  return host !== null && host === invoker.userId;
}

const notHost = (hostUserId: number | null) => ({ error: "not_host", hostUserId });

/** The HLS playlist is what the viewer <video> attaches to; see hls-serving.ts. */
const STREAM_ROUTE_PREFIX = "/stream/";

/**
 * `/stream/<channelId>/<file>` serves the running stream to the plugin's own
 * viewer. Registered public on purpose: a <video> element cannot send the
 * session token, and the files only exist while this plugin streams in that
 * voice channel. Everything else (state, controls) stays behind actions.
 */
export const handleStreamRoute = async (req: IncomingMessage, res: ServerResponse) => {
  const url = req.url ?? "";
  const path = url.split("?")[0] ?? "";
  // The host mounts plugin routes under /plugins/<pluginId>, so the marker is
  // not at the start of the path: find it and take everything after it.
  const markerAt = path.indexOf(STREAM_ROUTE_PREFIX);
  const rest = markerAt >= 0 ? path.slice(markerAt + STREAM_ROUTE_PREFIX.length) : "";
  const [channelRaw, ...fileParts] = rest.split("/");
  const channelId = Number(channelRaw);
  const file = fileParts.join("/");

  if (!Number.isInteger(channelId) || channelId <= 0 || !file) {
    res.writeHead(400, { "Content-Type": "text/plain" });
    res.end("expected /stream/<channelId>/<file>");
    return;
  }

  const entry = getHlsEntry(channelId);
  if (!entry) {
    res.writeHead(404, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end("no stream in this channel");
    return;
  }

  // A directory with segments but no playlist yet still gets a picture.
  if (file === "index.m3u8") writeFallbackPlaylist(entry);

  await serveHlsFile(req, res, entry, file);
};

export async function onLoad(ctx: PluginContext): Promise<void> {
  await baseOnLoad(ctx);
  // Kept for the read-only snapshot: it has no ctx of its own.
  pluginCtx = ctx;

  // Enable the client UI slots served from the client bundle.
  ctx.ui.enable();

  // The viewer's <video> reads the stream from here (see video-stage.tsx).
  // A single '*' is the only wildcard the route registry supports (no params),
  // so the channel and file name are parsed in the handler.
  ctx.http.get("/stream/*", (req, res) => handleStreamRoute(req, res));

  // Read-only live state for the UI.
    // Admin-Verwaltung der YouTube-Cookies (ohne Deploy, ohne SSH).
  ctx.actions.register({
    name: "vid:cookies-status",
    description: "Zeigt, ob YouTube-Cookies hinterlegt sind.",
    async executes(invoker: TInvokerContext) {
      const allowed = await ctx.permissions.userCan(Number(invoker.userId), "MANAGE_PLUGINS" as never);
      if (!allowed) return { error: "You do not have access to this action." };
      return readCookiesStatus();
    },
  });

  ctx.actions.register({
    name: "vid:cookies-set",
    description: "Hinterlegt YouTube-Cookies (Netscape-Export).",
    async executes(invoker: TInvokerContext, payload: unknown) {
      const p = payload as { content?: string; clear?: boolean } | undefined;
      const allowed = await ctx.permissions.userCan(Number(invoker.userId), "MANAGE_PLUGINS" as never);
      if (!allowed) return { error: "You do not have access to this action." };
      if (p?.clear === true) {
        const removed = clearCookies();
        return { ok: true, cleared: removed, status: readCookiesStatus() };
      }
      const result = saveCookies(p?.content ?? "");
      return { ...result, status: readCookiesStatus() };
    },
  });

ctx.actions.register({
    name: "vid:state",
    description: "Return the now-playing snapshot for the caller's voice channel.",
    async executes(invoker: TInvokerContext) {
      const ch = invoker.currentVoiceChannelId;
      if (!ch) {
        return {
          channelId: 0,
          nowPlaying: null,
          isPaused: false,
          volume: 100,
          queueCount: 0,
          upcoming: [],
          hostUserId: null,
          position: 0,
          duration: 0,
          canSeek: false,
          showStats: showStatsSetting(),
        };
      }
      return snapshot(ch);
    },
  });

  // Playback controls invoked from the topbar / full-screen UI.
  ctx.actions.register({
    name: "vid:control",
    description: "Host-only playback control: pause | resume | skip | stop | volume (0-100) | seek (seconds).",
    async executes(invoker: TInvokerContext, payload) {
      const ch = invoker.currentVoiceChannelId;
      if (!ch) return { error: "not_in_voice" };
      const p = payload as { op?: string; value?: number } | undefined;
      const op = p?.op;

      // Host-only: every op changes what everyone in the channel hears/sees.
      const host = syncController.getHostUserId(ch);
      if (!isHost(invoker, ch)) return notHost(host);

      switch (op) {
        case "pause":
          if (!syncController.isPlaying(ch)) return { error: "not_playing" };
          streamManager.pauseChannelStream(ch);
          syncController.setPaused(ch, true);
          break;
        case "resume":
          streamManager.resumeChannelStream(ch);
          syncController.setPaused(ch, false);
          break;
        case "skip": await syncController.skip(ch); break;
        case "remove": {
          const raw = Number(p?.value);
          if (!Number.isFinite(raw) || raw < 2) return { error: "invalid_value", value: p?.value };
          const removed = queueManager.remove(ch, Math.round(raw));
          if (!removed) return { error: "invalid_position", value: p?.value };
          break;
        }
        case "stop":
          // Destructive: tear the pipeline down as well, not just the queue state.
          streamManager.cleanup(ch);
          syncController.stop(ch);
          break;
        case "volume": {
          const raw = Number(p?.value);
          if (!Number.isFinite(raw)) return { error: "invalid_value", value: p?.value };
          syncController.setVolume(ch, Math.min(100, Math.max(0, Math.round(raw))));
          syncController.applyVolumeLive(ch);
          break;
        }
        case "seek": {
          const raw = Number(p?.value);
          if (!Number.isFinite(raw)) return { error: "invalid_value", value: p?.value };
          // Clamped to [0, duration] inside SyncController; unsupported seek is a
          // plain error result, never a throw.
          const result = syncController.seek(ch, raw);
          if (!result.ok) return { ...result, snapshot: snapshot(ch) };
          break;
        }
        default: return { error: "unknown_op", op };
      }
      return snapshot(ch);
    },
  });
}

export const onUnload = baseOnUnload;