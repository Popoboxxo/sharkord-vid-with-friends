/**
 * Unit tests for the log redaction helpers.
 *
 * Signed media URLs carry credentials in the query string; nothing secret may
 * reach the log.
 */
import { describe, it, expect } from "bun:test";
import { redactUrl, redactUrlsInText, redactCommand } from "../../src/utils/log-redact";

const SIGNED_URL =
  "https://rr3---sn-abc.googlevideo.com/videoplayback?expire=1700000000&sig=SECRETSIG&token=SECRETTOKEN&id=o-abc";

describe("log redaction", () => {
  it("drops the query string of a signed URL", () => {
    const redacted = redactUrl(SIGNED_URL);

    expect(redacted).not.toContain("SECRETSIG");
    expect(redacted).not.toContain("SECRETTOKEN");
    expect(redacted).not.toContain("expire=");
    expect(redacted).toContain("https://rr3---sn-abc.googlevideo.com/videoplayback");
    expect(redacted).toContain(`${SIGNED_URL.length} chars`);
    // Query keys stay visible for diagnosis, values never do.
    expect(redacted).toContain("expire,sig,token,id");
  });

  it("keeps plain URLs readable apart from their query", () => {
    expect(redactUrl("https://youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "https://youtube.com/watch (39 chars, query keys redacted: v)"
    );
  });

  it("handles empty and unparseable input without throwing", () => {
    expect(redactUrl("")).toBe("(none)");
    expect(redactUrl("not a url")).toBe("(unparseable URL, 9 chars)");
  });

  it("masks every URL embedded in free text", () => {
    const line = `yt-dlp error for ${SIGNED_URL} after retry`;
    const redacted = redactUrlsInText(line);

    expect(redacted).not.toContain("SECRETSIG");
    expect(redacted).toContain("yt-dlp error for https://rr3---sn-abc.googlevideo.com/videoplayback");
    expect(redacted).toContain("after retry");
  });

  it("redacts URLs inside a command array but keeps flags and paths", () => {
    const argv = ["/usr/bin/ffmpeg", "-i", SIGNED_URL, "-f", "rtp", "rtp://127.0.0.1:5000"];
    const redacted = redactCommand(argv);

    expect(redacted.join(" ")).not.toContain("SECRETSIG");
    expect(redacted[0]).toBe("/usr/bin/ffmpeg");
    expect(redacted[1]).toBe("-i");
    expect(redacted[3]).toBe("-f");
    expect(redacted[5]).toBe("rtp://127.0.0.1:5000");
  });
});
