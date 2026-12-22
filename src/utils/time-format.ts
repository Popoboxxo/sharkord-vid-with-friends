/**
 * Time formatting for the co-watching commands.
 * `12:34` / `1:02:03` for a duration in seconds.
 */

const pad2 = (value: number): string => String(value).padStart(2, "0");

export const formatDurationClock = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
};
