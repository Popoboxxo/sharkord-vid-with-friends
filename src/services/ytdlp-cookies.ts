/**
 * Verwaltung der YouTube-Cookies für yt-dlp.
 *
 * Warum im Plugin und nicht als Datei auf dem Server: der Admin soll Cookies
 * setzen können, ohne etwas zu deployen oder sich per SSH einzuloggen. Das
 * Plugin schreibt sie dorthin, wo yt-dlp sie liest (Volume der Compose-Datei).
 *
 * Format: Netscape-Cookies-Export. Alles andere wird abgewiesen, weil yt-dlp
 * sonst mit einer kryptischen Meldung scheitert.
 */
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Pfad der Cookie-Datei; per Env überschreibbar (Compose-Volume). */
export function cookiesPath(): string {
  return process.env.YTDLP_COOKIES_PATH ?? "/home/bun/.config/yt-dlp/cookies.txt";
}

export interface CookiesStatus {
  present: boolean;
  path: string;
  /** Unix ms der letzten Änderung, wenn vorhanden. */
  updatedAt?: number;
  /** Anzahl der Cookie-Zeilen (ohne Kommentare/Leerzeilen). */
  entries: number;
  /** Erste Zeile, damit man den Export wiedererkennt. */
  header?: string;
}

export function readCookiesStatus(): CookiesStatus {
  const path = cookiesPath();
  if (!existsSync(path)) return { present: false, path, entries: 0 };

  const content = readFileSync(path, "utf8");
  const lines = content.split("\n");
  const entries = lines.filter((l) => l.trim().length > 0 && !l.startsWith("#")).length;
  return {
    present: true,
    path,
    updatedAt: statSync(path).mtimeMs,
    entries,
    header: lines[0]?.trim().slice(0, 80),
  };
}

export type SetCookiesResult =
  | { ok: true; entries: number }
  | { ok: false; error: string };

/**
 * Prüft und speichert den Export.
 *
 * Die Prüfung ist bewusst streng: eine falsche Datei soll hier scheitern, mit
 * einem Satz, der sagt was zu tun ist - nicht später in yt-dlp.
 */
export function saveCookies(raw: string): SetCookiesResult {
  const text = normalizeCookiesInput(raw);
  if (text.length === 0) return { ok: false, error: "Keine Daten übergeben." };

  const firstLine = text.split("\n")[0]?.trim() ?? "";
  const looksNetscape =
    firstLine.includes("Netscape HTTP Cookie File") || firstLine.startsWith("# HTTP Cookie File");
  if (!looksNetscape) {
    return {
      ok: false,
      error:
        "Das sieht nicht wie ein Netscape-Cookies-Export aus. Die erste Zeile muss '# Netscape HTTP Cookie File' sein.",
    };
  }

  const entries = text
    .split("\n")
    .filter((l) => l.trim().length > 0 && !l.startsWith("#")).length;
  if (entries === 0) return { ok: false, error: "Der Export enthält keine Cookie-Zeilen." };

  const path = cookiesPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text + "\n", { mode: 0o600 });
  return { ok: true, entries };
}

export function clearCookies(): boolean {
  const path = cookiesPath();
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}


const NETSCAPE_HEADER = "# Netscape HTTP Cookie File";

/**
 * Accepts what an admin can realistically paste into a single-line setting.
 *
 * Two shapes:
 *  - a Netscape export (multi-line; literal "\n" sequences are turned into
 *    newlines because a one-line setting field often arrives that way), or
 *  - a browser Cookie header ("name=value; other=value") — converted into a
 *    Netscape file for .youtube.com so nobody has to hand-craft one.
 */
export function normalizeCookiesInput(raw: unknown): string {
  let text = String(raw ?? "").replace(/\\n/g, "\n").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (text.length === 0) return "";

  if (/Netscape HTTP Cookie File|# HTTP Cookie File/i.test(text)) {
    return text;
  }

  // Cookie header: name=value pairs separated by ";"
  if (text.includes("=") && !text.includes("\t") && !text.includes("\n")) {
    const expires = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    const lines: string[] = [NETSCAPE_HEADER];
    for (const part of text.split(";")) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const name = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (!name || /[\s]/.test(name)) continue;
      if (name === "__Secure-1PSID" || name === "__Secure-3PSID" || name === "SID" || name === "HSID" || name === "SSID" || name === "APISID" || name === "SAPISID") {
        lines.push(`.youtube.com\tTRUE\t/\tTRUE\t${expires}\t${name}\t${value}`);
        lines.push(`.google.com\tTRUE\t/\tTRUE\t${expires}\t${name}\t${value}`);
      } else {
        lines.push(`.youtube.com\tTRUE\t/\tTRUE\t${expires}\t${name}\t${value}`);
      }
    }
    if (lines.length > 1) return lines.join("\n");
  }
  return text;
}

/** Apply the value of the `youtubeCookies` plugin setting (empty clears). */
export function applyCookiesSetting(raw: unknown): SetCookiesResult {
  const text = normalizeCookiesInput(raw);
  if (text.length === 0) {
    clearCookies();
    return { ok: true, entries: 0 };
  }
  return saveCookies(text);
}

/**
 * The cookie file yt-dlp should use: the managed path when present, then the
 * legacy location next to the yt-dlp binary.
 */
export function activeCookiesPath(binDir?: string): string | undefined {
  const candidates = [cookiesPath()];
  if (binDir) candidates.push(join(binDir, "cookies.txt"));
  return candidates.find((candidate) => existsSync(candidate));
}
