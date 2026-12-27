// A computer's load, as its status beat to Kestrel Connect carries it (docs/designs/kestrel-connect.md, "A computer's
// status beat, as built"). Every desktop and worker node sends one, sealed under the account key, every `statusMs` the
// service's `welcome` names; any computer of the account (and later the phone) reads the others' latest from the
// service's device list. Pure and browser-safe: the server measures, everyone parses with `asMachineLoad`.

export const MACHINE_LOAD_VERSION = 1;

/** The longest sealed status body the service takes (`status-too-big` past it). */
export const MAX_STATUS_BODY = 2048;

/** A status this many beats old (2.5 × `statusMs`) no longer counts its computer as live. */
export const LIVE_BEATS = 2.5;

/** What the service beats at when its `welcome` names no other cadence. */
export const DEFAULT_STATUS_MS = 15_000;

export interface MachineLoad {
  v: typeof MACHINE_LOAD_VERSION;
  /** How busy the CPU was, across every core, since the last sample: 0..1. */
  cpu: number;
  /** Logical cores. */
  cores: number;
  /** The 1-minute load average, in a container its own; null where there is none (Windows) or it is not known (yet). Never a container's host's. */
  load1: number | null;
  /** Physical memory, in bytes. */
  memTotal: number;
  /** Memory a new program could have without swapping (free plus reclaimable cache), in bytes; at most `memTotal`. */
  memAvailable: number;
}

/** The share of a computer's memory a new program could have without swapping: 0..1. */
export const memoryFree = (load: Pick<MachineLoad, 'memTotal' | 'memAvailable'>): number => load.memAvailable / load.memTotal;

/** A computer's last status as another computer reads it: what it said, when the service took it, and whether that is recent. */
export interface MachineStatus {
  load: MachineLoad;
  /** When the service took the status (milliseconds since the epoch). */
  at: number;
  /** `at` within `LIVE_BEATS` × `statusMs` of now. */
  live: boolean;
}

// Bounds a status must fall within: anything past them is a malformed status, not a very large computer.
const MAX_CORES = 4096;
const MAX_LOAD = 1_000_000;
const MAX_BYTES = 2 ** 53 - 1;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A status beat's load, or null when it is malformed or of another version. Never throws. */
export function asMachineLoad(value: unknown): MachineLoad | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.v !== MACHINE_LOAD_VERSION) return null;
  const { cpu, cores, load1, memTotal, memAvailable } = r;
  if (!finite(cpu) || cpu < 0 || cpu > 1) return null;
  if (!finite(cores) || !Number.isInteger(cores) || cores < 1 || cores > MAX_CORES) return null;
  if (load1 !== null && (!finite(load1) || load1 < 0 || load1 > MAX_LOAD)) return null;
  if (!finite(memTotal) || !Number.isInteger(memTotal) || memTotal <= 0 || memTotal > MAX_BYTES) return null;
  if (!finite(memAvailable) || !Number.isInteger(memAvailable) || memAvailable < 0 || memAvailable > memTotal) return null;
  return { v: MACHINE_LOAD_VERSION, cpu, cores, load1: load1 as number | null, memTotal, memAvailable };
}

/** Whether a status the service took at `at` still counts its computer as live at `now`. */
export const isLive = (at: number, now: number, statusMs: number): boolean => now - at <= LIVE_BEATS * statusMs;
