/**
 * Integration tests for plugin entrypoint onLoad/onUnload.
 *
 * Referenced by: REQ-015, REQ-017
 */
import { describe, it, expect } from "bun:test";
import { onLoad, onUnload } from "../../src/plugin-lifecycle";
import { onLoad as onServerLoad } from "../../src/server/index";
import { syncController } from "../../src/utils/plugin-state";
import { createMockPluginContext } from "./mock-plugin-context";

describe("Plugin entrypoint lifecycle", () => {
  it("[REQ-015] should load and register commands", async () => {
    const ctx = createMockPluginContext();

    await onLoad(ctx as never);

    expect(ctx.commands.registered.has("vid-watch")).toBe(true);
    expect(ctx.commands.registered.has("vid-queue")).toBe(true);
    expect(ctx.commands.registered.has("vid-skip")).toBe(true);
    expect(ctx.commands.registered.has("vid-remove")).toBe(true);
    expect(ctx.commands.registered.has("vid-stop")).toBe(true);
    expect(ctx.commands.registered.has("vid-nowplaying")).toBe(true);
    expect(ctx.commands.registered.has("vid-pause")).toBe(true);
    expect(ctx.commands.registered.has("vid-resume")).toBe(true);
    expect(ctx.commands.registered.has("vid-volume")).toBe(true);
    expect(ctx.commands.registered.has("vid-debug-cache")).toBe(true);

    onUnload(ctx as never);
  });

  it("[REQ-017] should enable the UI slots during onLoad", async () => {
    const ctx = createMockPluginContext();

    // The SDK-2 entry (src/server/index.ts) wraps the lifecycle and enables UI.
    await onServerLoad(ctx as never);

    // SDK 2: the host renders the components exported by the client bundle;
    // the server half only enables the UI (ctx.ui.enable()).
    expect(ctx.ui.enableCalls).toBeGreaterThan(0);

    onUnload(ctx as never);
  });

  it("[REQ-017] should register vid:state and vid:control actions and a seek handler", async () => {
    const ctx = createMockPluginContext();

    await onServerLoad(ctx as never);

    expect(ctx.actions.registered.has("vid:state")).toBe(true);
    expect(ctx.actions.registered.has("vid:control")).toBe(true);
    // Seek restarts the pipeline, so the lifecycle must wire the capability.
    expect(syncController.canSeek()).toBe(true);

    onUnload(ctx as never);
  });

  it("[REQ-018-A] [REQ-018-B] [REQ-018-C] should register bitrate/volume settings with expected defaults", async () => {
    const ctx = createMockPluginContext();

    await onLoad(ctx as never);

    const defs = ctx.settings.registeredDefinitions;
    const video = defs.find((d) => d.key === "videoBitrate");
    const audio = defs.find((d) => d.key === "audioBitrate");
    const volume = defs.find((d) => d.key === "defaultVolume");
    const fullDownloadMode = defs.find((d) => d.key === "fullDownloadMode");

    // SDK 2's TPluginSettingDefinition has no min/max: the plugin clamps
    // ranges itself (utils/settings.ts).
    expect(video?.type).toBe("number");
    expect(video?.defaultValue).toBe(3000);

    expect(audio?.type).toBe("number");
    expect(audio?.defaultValue).toBe(128);

    expect(volume?.type).toBe("number");
    expect(volume?.defaultValue).toBe(75);

    expect(fullDownloadMode?.type).toBe("boolean");
    expect(fullDownloadMode?.defaultValue).toBe(false);

    onUnload(ctx as never);
  });

  it("[REQ-039] should log all plugin settings at startup", async () => {
    const ctx = createMockPluginContext();

    await onLoad(ctx as never);

    // Find structured startup settings log entry
    const settingsLog = ctx.logs.find(
      (l) => l.level === "log" && l.args.some((a) => typeof a === "string" && a.includes("[Settings]") && a.includes("plugin:loaded"))
    );

    expect(settingsLog).toBeDefined();

    // The second arg should be a JSON string with structured payload
    const jsonStr = settingsLog!.args[1] as string;
    const parsed = JSON.parse(jsonStr);
    expect(parsed).toHaveProperty("trigger", "plugin:loaded");
    expect(parsed).toHaveProperty("settings");
    expect(parsed.settings).toHaveProperty("videoBitrate");
    expect(parsed.settings).toHaveProperty("audioBitrate");
    expect(parsed.settings).toHaveProperty("defaultVolume");
    expect(parsed.settings).toHaveProperty("syncMode");
    expect(parsed.settings).toHaveProperty("fullDownloadMode");

    // Readable companion log should also be present
    const readableLog = ctx.logs.find(
      (l) => l.level === "log" && l.args.some((a) => typeof a === "string" && a.includes("[Settings:Readable]"))
    );
    expect(readableLog).toBeDefined();

    onUnload(ctx as never);
  });

  it("[REQ-026] should route every log call through ctx.logger and no longer register debugMode", async () => {
    const ctx = createMockPluginContext();

    await onLoad(ctx as never);

    // The deprecated flat aliases are gone from the context the plugin expects:
    // everything goes through the logger namespace.
    expect((ctx as Record<string, unknown>).log).toBeUndefined();
    expect((ctx as Record<string, unknown>).debug).toBeUndefined();
    expect((ctx as Record<string, unknown>).error).toBeUndefined();

    const defs = ctx.settings.registeredDefinitions;
    expect(defs.find((d) => d.key === "debugMode")).toBeUndefined();

    onUnload(ctx as never);
  });

  it("[REQ-017] should register the stream HTTP route the viewer reads", async () => {
    const ctx = createMockPluginContext();

    await onServerLoad(ctx as never);

    // The <video> in FULL_SCREEN cannot send the session token, so the route
    // is public and serves only files of the running stream (hls-serving.ts).
    const route = ctx.http.registered.get("GET /stream/*");
    expect(route).toBeDefined();
    expect(route!.options).toBeUndefined();

    onUnload(ctx as never);
  });

  it("[REQ-039] should register setting:set event listener", async () => {
    const ctx = createMockPluginContext();

    await onLoad(ctx as never);

    // Verify the setting:set listener was registered (SDK 2 event name)
    const handlers = ctx.events.handlers.get("setting:set");
    expect(handlers).toBeDefined();
    expect(handlers!.size).toBeGreaterThan(0);

    // Simulate a settings change event (debugMode no longer exists: SDK 2
    // diagnostics always run through ctx.logger.debug and the host filters).
    const logCountBefore = ctx.logs.length;
    ctx.settings.set("fullDownloadMode", true);
    ctx.events.emit("setting:set", { key: "fullDownloadMode", value: true });
    const logCountAfter = ctx.logs.length;

    // Should have logged at least structured + readable settings logs
    expect(logCountAfter).toBeGreaterThan(logCountBefore);

    const changeLogs = ctx.logs.slice(logCountBefore).filter(
      (l) => l.level === "log" && l.args.some((a) => typeof a === "string" && a.includes("[Settings]"))
    );
    expect(changeLogs.length).toBeGreaterThanOrEqual(1);

    const structuredChangeLog = ctx.logs.slice(logCountBefore).find(
      (l) => l.level === "log" && l.args.some((a) => typeof a === "string" && a.includes("[Settings]") && a.includes("setting:set"))
    );
    expect(structuredChangeLog).toBeDefined();
    const structuredPayload = JSON.parse(String(structuredChangeLog!.args[1]));
    expect(structuredPayload).toHaveProperty("settings");
    expect(structuredPayload.settings).toHaveProperty("videoBitrate");
    expect(structuredPayload.settings).toHaveProperty("audioBitrate");
    expect(structuredPayload.settings).toHaveProperty("defaultVolume");
    expect(structuredPayload.settings).toHaveProperty("syncMode");
    expect(structuredPayload.settings).toHaveProperty("fullDownloadMode", true);
    expect(Array.isArray(structuredPayload.changed)).toBe(true);

    const changedReadable = ctx.logs.slice(logCountBefore).find(
      (l) => l.level === "log" && l.args.some((a) => typeof a === "string" && a.includes("[Settings:Changed]"))
    );
    expect(changedReadable).toBeDefined();
    expect(String(changedReadable!.args[1])).toContain("fullDownloadMode:");
    expect(String(changedReadable!.args[1])).toContain("false -> true");

    const readableChangeLogs = ctx.logs.slice(logCountBefore).filter(
      (l) => l.level === "log" && l.args.some((a) => typeof a === "string" && a.includes("[Settings:Readable]"))
    );
    expect(readableChangeLogs.length).toBeGreaterThanOrEqual(1);

    onUnload(ctx as never);
  });

  it("[REQ-039] should apply fullDownloadMode from setting:set payload even when store read is stale", async () => {
    const ctx = createMockPluginContext();

    await onLoad(ctx as never);

    // Simulate runtime where setting backend remains stale (still false)
    // but event payload carries the new value.
    ctx.events.emit("setting:set", { key: "fullDownloadMode", value: true });

    const structuredChangeLog = ctx.logs.find(
      (l) => l.level === "log" && l.args.some((a) => typeof a === "string" && a.includes("[Settings]") && a.includes("setting:set"))
    );

    expect(structuredChangeLog).toBeDefined();
    const structuredPayload = JSON.parse(String(structuredChangeLog!.args[1]));
    expect(structuredPayload.settings).toHaveProperty("fullDownloadMode", true);

    const changedReadable = ctx.logs.find(
      (l) => l.level === "log" && l.args.some((a) => typeof a === "string" && a.includes("[Settings:Changed]"))
    );
    expect(changedReadable).toBeDefined();
    expect(String(changedReadable!.args[1])).toContain("fullDownloadMode: false -> true");

    onUnload(ctx as never);
  });
});
