/**
 * Cancellation marker for an in-flight stream start.
 *
 * A start that is aborted (stop pressed while resolving/downloading, a new
 * video started, the voice runtime closed) unwinds with this error so callers
 * can tell a deliberate cancel from a real failure.
 */
export class StreamCancelledError extends Error {
  constructor(message = "Stream start cancelled") {
    super(message);
    this.name = "StreamCancelledError";
  }
}

export const isStreamCancelled = (error: unknown): boolean =>
  error instanceof StreamCancelledError ||
  (error instanceof Error && error.name === "StreamCancelledError");

/** Reject as soon as the signal aborts, otherwise settle with the promise. */
export const raceWithAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new StreamCancelledError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new StreamCancelledError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      }
    );
  });
};

export const throwIfCancelled = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new StreamCancelledError();
};
