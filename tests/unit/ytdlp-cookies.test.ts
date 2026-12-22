/**
 * Cookie-Verwaltung: ablehnen, was yt-dlp nicht lesen kann, und nur gültige
 * Exporte ablegen. Genau hier ist ein falsches "ok" teuer - dann scheitert
 * später der Video-Start mit einer Meldung, die niemand zuordnen kann.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { activeCookiesPath, applyCookiesSetting, clearCookies, cookiesPath, normalizeCookiesInput, readCookiesStatus, saveCookies } from "../../src/services/ytdlp-cookies";

const VALID = `# Netscape HTTP Cookie File
.youtube.com\tTRUE\t/\tTRUE\t1800000000\tVISITOR_INFO1_LIVE\tabc123
.youtube.com\tTRUE\t/\tTRUE\t1800000000\tPREF\tde
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cookies-"));
  process.env.YTDLP_COOKIES_PATH = join(dir, "cookies.txt");
});
afterEach(() => {
  delete process.env.YTDLP_COOKIES_PATH;
  rmSync(dir, { recursive: true, force: true });
});

describe("YouTube-Cookies", () => {
  it("meldet fehlende Cookies als fehlend, nicht als Fehler", () => {
    const s = readCookiesStatus();
    expect(s.present).toBe(false);
    expect(s.entries).toBe(0);
    expect(s.path).toContain("cookies.txt");
  });

  it("weist ab, was kein Netscape-Export ist", () => {
    const r = saveCookies("ich bin keine cookiedatei");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("Netscape");
    expect(readCookiesStatus().present).toBe(false);
  });

  it("weist leere Exporte ab", () => {
    const r = saveCookies("# Netscape HTTP Cookie File\n");
    expect(r.ok).toBe(false);
  });

  it("speichert einen gültigen Export und zählt die Einträge", () => {
    const r = saveCookies(VALID);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.entries).toBe(2);

    const s = readCookiesStatus();
    expect(s.present).toBe(true);
    expect(s.entries).toBe(2);
    expect(s.updatedAt).toBeGreaterThan(0);
    expect(readFileSync(cookiesPath(), "utf8")).toContain("VISITOR_INFO1_LIVE");
  });

  it("entfernt Cookies wieder", () => {
    saveCookies(VALID);
    expect(clearCookies()).toBe(true);
    expect(readCookiesStatus().present).toBe(false);
    expect(clearCookies()).toBe(false);
  });
});

describe("Cookies aus der Plugin-Einstellung (secret-Feld)", () => {
  it("wandelt eine Cookie-Zeile aus den DevTools in einen Netscape-Export", () => {
    const out = normalizeCookiesInput("VISITOR_INFO1_LIVE=abc123; PREF=de&hl=en; SID=secretSid");
    expect(out).toContain("# Netscape HTTP Cookie File");
    expect(out).toContain(".youtube.com\tTRUE\t/\tTRUE\t");
    expect(out).toContain("\tVISITOR_INFO1_LIVE\tabc123");
    expect(out).toContain("\tSID\tsecretSid");
    const r = applyCookiesSetting("VISITOR_INFO1_LIVE=abc123; PREF=de");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.entries).toBeGreaterThanOrEqual(2);
    expect(readCookiesStatus().present).toBe(true);
  });

  it("akzeptiert einen Netscape-Export mit literalen \\n-Folgen (einzeiliges Feld)", () => {
    const oneLine = VALID.trim().replace(/\n/g, "\\n");
    const text = normalizeCookiesInput(oneLine);
    expect(text.split("\n").length).toBe(3);
    const r = applyCookiesSetting(oneLine);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.entries).toBe(2);
  });

  it("leerer Wert entfernt die Cookies wieder", () => {
    applyCookiesSetting("VISITOR_INFO1_LIVE=abc");
    expect(readCookiesStatus().present).toBe(true);
    const r = applyCookiesSetting("");
    expect(r.ok).toBe(true);
    expect(readCookiesStatus().present).toBe(false);
  });

  it("aktiver Pfad: verwalteter Pfad zuerst, dann der alte neben yt-dlp", () => {
    expect(activeCookiesPath()).toBeUndefined();
    applyCookiesSetting("SID=abc");
    expect(activeCookiesPath()).toBe(cookiesPath());
    const legacy = join(dir, "bin");
    expect(activeCookiesPath(legacy)).toBe(cookiesPath());
  });
});
