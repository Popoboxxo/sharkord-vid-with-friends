import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultFfmpegSha256,
  defaultFfmpegUrl,
  defaultYtDlpSha256,
  defaultYtDlpUrl,
  dependencyBinaryName,
  installAllDependencies,
  installVerifiedBinary,
  isInstallArmed,
  validateSource,
} from "../../src/services/dependency-install";
import { INSTALL_GATE_HELP, registerInstallDepsCommand } from "../../src/commands/install-deps";

const script = Buffer.from("#!/bin/sh\necho fake-tool 1.0\nexit 0\n");
const sha = createHash("sha256").update(script).digest("hex");
const fakeFetch = (bytes: Uint8Array, counter?: { calls: number }) =>
  (async () => {
    if (counter) counter.calls++;
    return new Response(bytes as unknown as BodyInit, { status: 200 });
  }) as unknown as typeof fetch;

const failingProbe = () => ({ ok: false as const, message: "does not run" });

describe("dependency defaults", () => {
  it("ships recommended https URLs and 64-hex checksums per platform", () => {
    expect(defaultFfmpegUrl("linux", "x64")).toContain("ffmpeg-linux-x64");
    expect(defaultFfmpegUrl("win32", "x64")).toContain("ffmpeg-win32-x64");
    expect(defaultYtDlpUrl("linux", "x64")).toContain("yt-dlp_linux");
    expect(defaultFfmpegSha256("linux", "x64")).toBe("e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99");
    expect(defaultYtDlpSha256("linux", "x64")).toMatch(/^[0-9a-f]{64}$/);
    expect(dependencyBinaryName("yt-dlp", "win32")).toBe("yt-dlp.exe");
  });
});

describe("validateSource", () => {
  it("requires https and a 64-hex checksum", () => {
    expect(validateSource("https://example.test/a", sha).ok).toBe(true);
    expect(validateSource("http://example.test/a", sha).ok).toBe(false);
    expect(validateSource("not a url", sha).ok).toBe(false);
    expect(validateSource("https://example.test/a", "abc").ok).toBe(false);
    expect(validateSource("https://example.test/a", sha.toUpperCase()).ok).toBe(true);
  });
});

describe("isInstallArmed", () => {
  it("only accepts install (trimmed, case-insensitive)", () => {
    expect(isInstallArmed("install")).toBe(true);
    expect(isInstallArmed("  INSTALL ")).toBe(true);
    expect(isInstallArmed("")).toBe(false);
    expect(isInstallArmed("installation")).toBe(false);
    expect(isInstallArmed(undefined)).toBe(false);
  });
});

describe("installVerifiedBinary", () => {
  it("downloads, verifies the sha256 and writes an executable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vid-deps-"));
    const target = join(dir, "bin", "ffmpeg");
    const res = await installVerifiedBinary({ url: "https://example.test/ffmpeg", sha256: sha, targetPath: target, fetchImpl: fakeFetch(script) });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.action).toBe("installed");
      expect(res.version).toBe("fake-tool 1.0");
      expect(readFileSync(target).equals(script)).toBe(true);
      if (process.platform !== "win32") expect(statSync(target).mode & 0o777).toBe(0o755);
    }
  });

  it("rejects a checksum mismatch and writes nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vid-deps-"));
    const target = join(dir, "bin", "ffmpeg");
    const res = await installVerifiedBinary({ url: "https://example.test/ffmpeg", sha256: sha, targetPath: target, fetchImpl: fakeFetch(Buffer.from("tampered")) });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("checksum mismatch");
    expect(existsSync(target)).toBe(false);
  });

  it("removes the file when the binary does not run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vid-deps-"));
    const target = join(dir, "bin", "ffmpeg");
    const res = await installVerifiedBinary({ url: "https://example.test/ffmpeg", sha256: sha, targetPath: target, fetchImpl: fakeFetch(script), probe: failingProbe });
    expect(res.ok).toBe(false);
    expect(existsSync(target)).toBe(false);
  });

  it("skips the download when the right build is already in place", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vid-deps-"));
    const target = join(dir, "bin", "ffmpeg");
    await installVerifiedBinary({ url: "https://example.test/ffmpeg", sha256: sha, targetPath: target, fetchImpl: fakeFetch(script) });
    const counter = { calls: 0 };
    const again = await installVerifiedBinary({ url: "https://example.test/ffmpeg", sha256: sha, targetPath: target, fetchImpl: fakeFetch(script, counter) });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.action).toBe("already");
    expect(counter.calls).toBe(0);
  });

  it("refuses http URLs without calling fetch", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vid-deps-"));
    const counter = { calls: 0 };
    const res = await installVerifiedBinary({ url: "http://example.test/ffmpeg", sha256: sha, targetPath: join(dir, "ffmpeg"), fetchImpl: fakeFetch(script, counter) });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("https");
    expect(counter.calls).toBe(0);
  });
});

describe("installAllDependencies", () => {
  it("installs both binaries and reports each outcome", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vid-deps-"));
    const opts = {
      dataDir: dir,
      ffmpegUrl: "https://example.test/ffmpeg",
      ffmpegSha256: sha,
      ytDlpUrl: "https://example.test/yt-dlp",
      ytDlpSha256: sha,
      platform: "linux",
      fetchImpl: fakeFetch(script),
    };
    const first = await installAllDependencies(opts);
    expect(first.ok).toBe(true);
    expect(first.lines.length).toBe(2);
    expect(first.lines[0]).toContain("ffmpeg: installed");
    expect(first.lines[1]).toContain("yt-dlp: installed");
    expect(existsSync(join(dir, "bin", "ffmpeg"))).toBe(true);
    expect(existsSync(join(dir, "bin", "yt-dlp"))).toBe(true);

    const second = await installAllDependencies({ ...opts, fetchImpl: fakeFetch(script, { calls: 0 }) });
    expect(second.ok).toBe(true);
    expect(second.lines.every((line) => line.includes("already installed"))).toBe(true);
  });
});

describe("vid-install-deps command", () => {
  const make = (gate: string, fetchImpl: typeof fetch, can = true) => {
    const settings = new Map<string, string>([
      ["dependencyInstall", gate],
      ["ffmpegDownloadUrl", "https://example.test/ffmpeg"],
      ["ffmpegDownloadSha256", sha],
      ["ytDlpDownloadUrl", "https://example.test/yt-dlp"],
      ["ytDlpDownloadSha256", sha],
    ]);
    let cmd: { name: string; executes: (inv: { userId: number }, args: Record<string, never>) => Promise<unknown> } | undefined;
    const ctx = {
      dataPath: mkdtempSync(join(tmpdir(), "vid-deps-cmd-")),
      fetchImpl,
      logger: { log: () => {}, error: () => {} },
      commands: { register: (c: never) => { cmd = c as never; } },
      permissions: { userCan: async () => can },
    };
    registerInstallDepsCommand(ctx as never, {
      get: (key) => settings.get(key),
      set: (key, value) => { settings.set(key, value); },
    });
    return { settings, run: () => cmd!.executes({ userId: 1 }, {} as Record<string, never>), name: () => cmd!.name };
  };

  it("refuses until the gate is armed", async () => {
    const { run, name } = make("", fakeFetch(script));
    expect(name()).toBe("vid-install-deps");
    const reply = String(await run());
    expect(reply).toBe(INSTALL_GATE_HELP);
  });

  it("installs, clears the gate and reports both binaries when armed", async () => {
    const { run, settings } = make("install", fakeFetch(script));
    const reply = String(await run());
    expect(reply).toContain("Dependencies installiert");
    expect(reply).toContain("ffmpeg: installed");
    expect(reply).toContain("yt-dlp: installed");
    expect(settings.get("dependencyInstall")).toBe("");
  });

  it("keeps the gate armed on failure and requires MANAGE_PLUGINS", async () => {
    const bad = make("install", fakeFetch(Buffer.from("wrong bytes")));
    const badReply = String(await bad.run());
    expect(badReply).toContain("Installation fehlgeschlagen");
    expect(badReply).toContain("checksum mismatch");
    expect(bad.settings.get("dependencyInstall")).toBe("install");

    const denied = make("install", fakeFetch(script), false);
    expect(String(await denied.run())).toBe("You do not have access to this command.");
    expect(denied.settings.get("dependencyInstall")).toBe("install");
  });
});
