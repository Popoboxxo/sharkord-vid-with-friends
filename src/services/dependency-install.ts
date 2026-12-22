/**
 * Dependency installer for the plugin data directory: downloads ffmpeg and
 * yt-dlp only after the admin explicitly armed the install setting, verifies
 * https, pinned SHA-256 and the executable itself, then writes atomically.
 *
 * Binaries land in `<pluginData>/bin`, which the binary lookups check before
 * the plugin folder and PATH, so they survive plugin updates.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface DependencyBuild {
  url: string;
  sha256: string;
  bytes: number;
}

export const FFMPEG_RELEASE = "b6.1.1";
export const YTDLP_RELEASE = "2026.12.12";

const ffmpegUrl = (asset: string): string =>
  `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_RELEASE}/${asset}`;
const ytDlpUrl = (asset: string): string =>
  `https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_RELEASE}/${asset}`;

export const FFMPEG_BUILDS: Record<string, DependencyBuild> = {
  "linux-x64": { url: ffmpegUrl("ffmpeg-linux-x64"), sha256: "e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99", bytes: 79826272 },
  "linux-arm64": { url: ffmpegUrl("ffmpeg-linux-arm64"), sha256: "6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce", bytes: 51134160 },
  "win32-x64": { url: ffmpegUrl("ffmpeg-win32-x64"), sha256: "04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00", bytes: 82797568 },
  "darwin-arm64": { url: ffmpegUrl("ffmpeg-darwin-arm64"), sha256: "a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584", bytes: 45568216 },
  "darwin-x64": { url: ffmpegUrl("ffmpeg-darwin-x64"), sha256: "ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894", bytes: 78862176 },
};

export const YTDLP_BUILDS: Record<string, DependencyBuild> = {
  "linux-x64": { url: ytDlpUrl("yt-dlp_linux"), sha256: "57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a", bytes: 41443808 },
  "linux-arm64": { url: ytDlpUrl("yt-dlp_linux_aarch64"), sha256: "13bfe554bc33a4c476a57f95484ddc3003a67d57381002ce2193005b84cbb81a", bytes: 40853744 },
  "win32-x64": { url: ytDlpUrl("yt-dlp.exe"), sha256: "4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6", bytes: 23676803 },
  "darwin-arm64": { url: ytDlpUrl("yt-dlp_macos"), sha256: "1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619", bytes: 37929376 },
  "darwin-x64": { url: ytDlpUrl("yt-dlp_macos"), sha256: "1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619", bytes: 37929376 },
};

const hostKey = (platform: string, arch: string): string => `${platform}-${arch}`;

export function defaultFfmpegUrl(platform: string = process.platform, arch: string = process.arch): string {
  return FFMPEG_BUILDS[hostKey(platform, arch)]?.url ?? "";
}
export function defaultFfmpegSha256(platform: string = process.platform, arch: string = process.arch): string {
  return FFMPEG_BUILDS[hostKey(platform, arch)]?.sha256 ?? "";
}
export function defaultYtDlpUrl(platform: string = process.platform, arch: string = process.arch): string {
  return YTDLP_BUILDS[hostKey(platform, arch)]?.url ?? "";
}
export function defaultYtDlpSha256(platform: string = process.platform, arch: string = process.arch): string {
  return YTDLP_BUILDS[hostKey(platform, arch)]?.sha256 ?? "";
}

export function dependencyBinaryName(kind: "ffmpeg" | "yt-dlp", platform: string = process.platform): string {
  return platform === "win32" ? `${kind}.exe` : kind;
}

export const INSTALL_GATE_VALUE = "install";

/** The gate setting must contain exactly "install" (case-insensitive, trimmed). */
export function isInstallArmed(value: unknown): boolean {
  return String(value ?? "").trim().toLowerCase() === INSTALL_GATE_VALUE;
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function probeBinary(target: string): { ok: true; version: string } | { ok: false; message: string } {
  try {
    const res = spawnSync(target, ["-version"], { encoding: "utf8", timeout: 10_000 });
    if (res.error) return { ok: false, message: res.error.message };
    if (res.status !== 0) return { ok: false, message: `exit code ${res.status ?? "unknown"}` };
    const first = (res.stdout ?? "").split("\n")[0]?.trim() ?? "";
    if (!first) return { ok: false, message: "no version output" };
    return { ok: true, version: first };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export interface InstallBinaryOptions {
  url: string;
  sha256: string;
  targetPath: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  now?: () => number;
  /** Probe command used instead of spawnSync (tests). */
  probe?: (target: string) => { ok: true; version: string } | { ok: false; message: string };
}

export type InstallBinaryResult =
  | { ok: true; action: "already" | "installed"; path: string; version: string }
  | { ok: false; message: string };

export function validateSource(url: string, sha256: string): { ok: true; sha256: string; url: string } | { ok: false; message: string } {
  let parsed: URL;
  try {
    parsed = new URL(String(url ?? "").trim());
  } catch {
    return { ok: false, message: "download URL is not a valid URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, message: `download URL must use https (got ${parsed.protocol})` };
  }
  const hash = String(sha256 ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    return { ok: false, message: "SHA-256 must be 64 hex characters" };
  }
  return { ok: true, sha256: hash, url: parsed.toString() };
}

/** Downloads, checks SHA-256, probes the binary and writes it atomically. */
export async function installVerifiedBinary(options: InstallBinaryOptions): Promise<InstallBinaryResult> {
  const check = validateSource(options.url, options.sha256);
  if (!check.ok) return { ok: false, message: check.message };
  const probe = options.probe ?? probeBinary;
  const target = options.targetPath;

  // Already in place and the right build: nothing to download.
  if (existsSync(target)) {
    try {
      const existingHash = sha256Hex(readFileSync(target));
      if (existingHash === check.sha256) {
        const result = probe(target);
        if (result.ok) return { ok: true, action: "already", path: target, version: result.version };
      }
    } catch {
      // unreadable existing file: fall through and replace it
    }
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  const maxBytes = options.maxBytes ?? 200 * 1024 * 1024;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let data: Uint8Array;
  try {
    const res = await fetchImpl(check.url, { signal: controller.signal });
    if (!res.ok) return { ok: false, message: `download failed: HTTP ${res.status}` };
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length === 0) return { ok: false, message: "download was empty" };
    if (buf.length > maxBytes) return { ok: false, message: `download too large (${buf.length} bytes)` };
    data = buf;
  } catch (err) {
    return { ok: false, message: `download failed: ${controller.signal.aborted ? "timed out" : err instanceof Error ? err.message : String(err)}` };
  } finally {
    clearTimeout(timer);
  }

  const digest = sha256Hex(data);
  if (digest !== check.sha256) {
    return { ok: false, message: `checksum mismatch (got ${digest}, expected ${check.sha256}); nothing written. Update the SHA-256 setting only if you trust the new file.` };
  }

  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${(options.now ?? Date.now)()}`;
  try {
    writeFileSync(tmp, data, { mode: 0o755 });
    if (process.platform !== "win32") chmodSync(tmp, 0o755);
    renameSync(tmp, target);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    return { ok: false, message: `could not write ${target}: ${err instanceof Error ? err.message : String(err)}` };
  }

  const probed = probe(target);
  if (!probed.ok) {
    try {
      unlinkSync(target);
    } catch {
      // leave it for inspection
    }
    return { ok: false, message: `downloaded file did not run (${probed.message}); removed again` };
  }
  return { ok: true, action: "installed", path: target, version: probed.version };
}

export interface InstallAllOptions {
  dataDir: string;
  ffmpegUrl: string;
  ffmpegSha256: string;
  ytDlpUrl: string;
  ytDlpSha256: string;
  platform?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  probe?: (target: string) => { ok: true; version: string } | { ok: false; message: string };
}

export interface InstallAllResult {
  ok: boolean;
  lines: string[];
}

/** Installs ffmpeg and yt-dlp into `<dataDir>/bin`; reports both outcomes. */
export async function installAllDependencies(options: InstallAllOptions): Promise<InstallAllResult> {
  const platform = options.platform ?? process.platform;
  const binDir = path.join(options.dataDir, "bin");
  const lines: string[] = [];
  let ok = true;
  const jobs: Array<{ label: string; url: string; sha256: string; file: string }> = [
    { label: "ffmpeg", url: options.ffmpegUrl, sha256: options.ffmpegSha256, file: dependencyBinaryName("ffmpeg", platform) },
    { label: "yt-dlp", url: options.ytDlpUrl, sha256: options.ytDlpSha256, file: dependencyBinaryName("yt-dlp", platform) },
  ];
  for (const job of jobs) {
    const result = await installVerifiedBinary({
      url: job.url,
      sha256: job.sha256,
      targetPath: path.join(binDir, job.file),
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      now: options.now,
      probe: options.probe,
    });
    if (result.ok) {
      const prefix = result.action === "already" ? "already installed" : "installed";
      lines.push(`${job.label}: ${prefix} -> ${result.path} (${result.version})`);
    } else {
      ok = false;
      lines.push(`${job.label}: FAILED - ${result.message}`);
    }
  }
  return { ok, lines };
}
