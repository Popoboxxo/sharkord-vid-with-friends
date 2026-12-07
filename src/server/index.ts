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
 */

import type { PluginContext, TInvokerContext } from "@sharkord/plugin-sdk";

import { onLoad as baseOnLoad, onUnload as baseOnUnload } from "../plugin-lifecycle";
import { queueManager, syncController } from "../utils/plugin-state";

/** Snapshot consumed by the client UI (topbar badge + queue card/panel). */
function snapshot(channelId: number) {
  const state = queueManager.getState(channelId);
  return {
    channelId,
    nowPlaying: state.current ? { title: state.current.title, duration: state.current.duration } : null,
    isPaused: syncController.isPaused(channelId),
    volume: syncController.getVolume(channelId),
    queueCount: state.size,
    upcoming: state.upcoming.slice(0, 8).map((i) => i.title),
  };
}

export async function onLoad(ctx: PluginContext): Promise<void> {
  await baseOnLoad(ctx);

  // Enable the client UI slots served from the client bundle.
  ctx.ui.enable();

  // Read-only live state for the UI.
  ctx.actions.register({
    name: "vid:state",
    description: "Return the now-playing snapshot for the caller's voice channel.",
    async executes(invoker: TInvokerContext) {
      const ch = invoker.currentVoiceChannelId;
      if (!ch) return { channelId: 0, nowPlaying: null, isPaused: false, volume: 100, queueCount: 0, upcoming: [] };
      return snapshot(ch);
    },
  });

  // Playback controls invoked from the topbar / full-screen UI.
  ctx.actions.register({
    name: "vid:control",
    description: "Control playback: pause | resume | skip | stop | volume (value 0-100).",
    async executes(invoker: TInvokerContext, payload) {
      const ch = invoker.currentVoiceChannelId;
      if (!ch) return { error: "not_in_voice" };
      const p = payload as { op?: string; value?: number } | undefined;
      const op = p?.op;
      switch (op) {
        case "pause": syncController.setPaused(ch, true); break;
        case "resume": syncController.setPaused(ch, false); break;
        case "skip": await syncController.skip(ch); break;
        case "stop": syncController.stop(ch); break;
        case "volume": {
          const raw = Number(p?.value);
          if (!Number.isFinite(raw)) return { error: "invalid_value", value: p?.value };
          syncController.setVolume(ch, Math.min(100, Math.max(0, Math.round(raw))));
          break;
        }
        default: return { error: "unknown_op", op };
      }
      return snapshot(ch);
    },
  });
}

export const onUnload = baseOnUnload;
