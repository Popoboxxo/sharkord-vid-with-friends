import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG_BUILDS, YTDLP_BUILDS } from "../../src/services/dependency-install";

type Row = { tool: string; platform: string; asset: string; sha256: string; bytes: number };
const parse = (tool: string): Row[] => {
  const md = readFileSync(join(import.meta.dir, "..", "..", "DEPENDENCIES.md"), "utf8");
  return md.split("\n").filter((l) => l.startsWith(`| ${tool} |`)).map((l) => {
    const c = l.split("|").map((x) => x.trim());
    return { tool: c[1], platform: c[2], asset: c[3], sha256: c[4], bytes: Number(c[5]) };
  });
};

describe("DEPENDENCIES.md matches installer tables", () => {
  it("ffmpeg and yt-dlp rows equal FFMPEG_BUILDS / YTDLP_BUILDS", () => {
    for (const [tool, builds] of [["ffmpeg", FFMPEG_BUILDS], ["yt-dlp", YTDLP_BUILDS]] as const) {
      const rows = parse(tool);
      expect(rows.length).toBe(5);
      for (const row of rows) {
        const b = (builds as Record<string, { url: string; sha256: string; bytes: number }>)[row.platform];
        expect(b).toBeDefined();
        expect(b.sha256).toBe(row.sha256);
        expect(b.bytes).toBe(row.bytes);
        expect(b.url.endsWith(`/${row.asset}`)).toBe(true);
      }
    }
  });
});
