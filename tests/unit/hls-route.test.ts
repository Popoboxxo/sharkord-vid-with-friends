import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Writable } from "stream";
import type { IncomingMessage, ServerResponse } from "http";

const state: { handler: ((req: IncomingMessage, res: ServerResponse) => unknown) | null } = { handler: null };

const fakeRes = () => {
  const out = { status: 0, headers: {} as Record<string, string>, chunks: [] as Buffer[] };
  const res = new Writable({
    write(chunk, _enc, cb) {
      out.chunks.push(Buffer.from(chunk));
      cb();
    },
  }) as unknown as ServerResponse & Writable & {
    writeHead: (s: number, h?: Record<string, string>) => unknown;
    setHeader: (n: string, v: string) => void;
    getHeader: (n: string) => string | undefined;
  };
  (res as any).writeHead = (status: number, headers?: Record<string, string>) => {
    out.status = status;
    if (headers) Object.assign(out.headers, headers);
    return res;
  };
  (res as any).setHeader = (name: string, value: string) => {
    out.headers[name] = value;
  };
  (res as any).getHeader = (name: string) => out.headers[name];
  return { res, out };
};

describe("HLS route path parsing", () => {
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "vid-hls-route-"));
    const { openHlsDir } = await import("../../src/stream/hls-serving");
    openHlsDir(dir, 13);
    const channelDir = join(dir, "vid-hls", "13");
    mkdirSync(channelDir, { recursive: true });
    writeFileSync(join(channelDir, "index.m3u8"), "#EXTM3U\n#EXTINF:4.0,\nseg-1.ts\n");
    writeFileSync(join(channelDir, "seg-1.ts"), Buffer.from([0x47, 0x40, 0x11, 0x10]));
    const mod = await import("../../src/server/index");
    state.handler = mod.handleStreamRoute as never;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const call = async (url: string) => {
    const { res, out } = fakeRes();
    const req = { url, headers: {}, method: "GET" } as unknown as IncomingMessage;
    await state.handler!(req, res);
    const w = res as unknown as Writable;
    if (!w.writableEnded) await new Promise<void>((done) => w.once("finish", () => done()));
    return { status: out.status, body: Buffer.concat(out.chunks).toString("utf8") };
  };

  it("serves a playlist when the host prefixes the plugin mount path", async () => {
    const r = await call("/plugins/sharkord-vid-with-friends/stream/13/index.m3u8");
    expect(r.status).toBe(200);
    expect(r.body).toContain("#EXTM3U");
  });

  it("still serves the bare route path used in unit wiring", async () => {
    const r = await call("/stream/13/index.m3u8");
    expect(r.status).toBe(200);
    expect(r.body).toContain("#EXTM3U");
  });

  it("serves a segment with the host prefix", async () => {
    const r = await call("/plugins/sharkord-vid-with-friends/stream/13/seg-1.ts");
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThan(0);
  });

  it("rejects a path without channel and file", async () => {
    const r = await call("/plugins/sharkord-vid-with-friends/stream/");
    expect(r.status).toBe(400);
  });

  it("answers 404 for a channel that is not streaming", async () => {
    const r = await call("/plugins/sharkord-vid-with-friends/stream/99/index.m3u8");
    expect(r.status).toBe(404);
  });
});
