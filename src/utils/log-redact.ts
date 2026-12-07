/**
 * Log redaction helpers.
 *
 * Signed media/CDN URLs (googlevideo, etc.) carry short-lived credentials in
 * their query string. They must never reach the log verbatim: log the origin,
 * the path and the length instead, and mask any URL embedded in free text.
 */

/** Describe a URL without its credentials: origin + path, length, query keys only. */
export const redactUrl = (url: string): string => {
  if (!url) return "(none)";
  try {
    const parsed = new URL(url);
    const queryKeys = [...parsed.searchParams.keys()];
    const queryInfo = queryKeys.length > 0 ? `, query keys redacted: ${queryKeys.join(",")}` : "";
    return `${parsed.origin}${parsed.pathname} (${url.length} chars${queryInfo})`;
  } catch {
    return `(unparseable URL, ${url.length} chars)`;
  }
};

/** Mask every http(s) URL embedded in a free-text log line. */
export const redactUrlsInText = (text: string): string =>
  text.replace(/https?:\/\/[^\s"'`]+/g, (match) => redactUrl(match));

/**
 * Redact every http(s) URL inside an argv-style command array, keeping the
 * flags and file paths readable.
 */
export const redactCommand = (argv: readonly string[]): string[] =>
  argv.map((arg) => redactUrlsInText(arg));
