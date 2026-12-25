// Lengths of time for --timeout, written as a whole number and one unit: 30m, 24h, 7d.
const UNITS = [
  { unit: "d", ms: 86_400_000 },
  { unit: "h", ms: 3_600_000 },
  { unit: "m", ms: 60_000 },
  { unit: "s", ms: 1_000 },
] as const;

export const MAX_TIMEOUT_MS = 365 * 86_400_000;

export function parseDuration(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value);
  const unit = UNITS.find((u) => u.unit === match?.[2]);
  const ms = match && unit ? Number(match[1]) * unit.ms : 0;
  if (ms <= 0 || ms > MAX_TIMEOUT_MS) {
    throw new Error(
      "--timeout must be a length such as 30m, 24h or 7d (units s, m, h, d), from 1s to 365d",
    );
  }
  return ms;
}

// The same length in the largest unit that divides it exactly: 86400000 is 1d, 5400000 is 90m.
// A length that is not a whole number of seconds is shown in milliseconds.
export function formatDuration(ms: number): string {
  const unit = UNITS.find((u) => ms % u.ms === 0);
  return unit ? `${ms / unit.ms}${unit.unit}` : `${ms}ms`;
}
