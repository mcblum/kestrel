// Node timers accept signed 32-bit millisecond delays.
export const MAX_TIMEOUT_MINUTES = Math.floor(2_147_483_647 / 60_000);
export const DEFAULT_TIMEOUT_MINUTES = 30;

export function validTimeoutMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_TIMEOUT_MINUTES;
}

export const TIMEOUT_PROBLEM = `Enter a whole number of minutes from 1 to ${MAX_TIMEOUT_MINUTES}.`;
export const minuteLabel = (minutes: number) => `${minutes} minute${minutes === 1 ? '' : 's'}`;
