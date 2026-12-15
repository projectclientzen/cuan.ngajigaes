export interface Clock {
  now(): Date;
}

/** Jam tetap simulasi: 15 Des 2026 23.59 WIB. */
export const DEMO_NOW_ISO = "2026-12-15T23:59:00+07:00";
export const demoClock: Clock = { now: () => new Date(DEMO_NOW_ISO) };
export const systemClock: Clock = { now: () => new Date() };
