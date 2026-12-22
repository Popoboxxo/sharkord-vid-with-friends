/** Clamps a numeric setting, falling back when the value is unusable. */
export function clampNumber(value: unknown, min: number, max: number, fallback?: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || (value === null || value === "")) return fallback ?? min;
  return Math.max(min, Math.min(max, n));
}
