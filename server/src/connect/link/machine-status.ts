// Computers' status beats, sealed and opened (kestrel-connect.md, "A computer's status beat, as built";
// connect/machine-load.ts has the load). A status is sealed under the account key, bound to the device that sends it
// (associated data `status|<deviceId>|<generation>`), so one device's status cannot be passed off as another's, and
// the service carries it as an opaque string of at most `MAX_STATUS_BODY` characters: `<generation>.<sealed>`.
//
// Reading: the service pushes each status another device sends as a `status` notice, and a `statuses` snapshot of the
// others' latest right after `welcome`; its device list carries them too, as a fallback. `MachineStatuses` opens each
// (a wrong key, another device's binding or a bad shape is null, never a throw) and holds the latest per computer, so
// `loads()` answers at once from what is held. Nothing polls or re-reads.
import { asMachineLoad, DEFAULT_STATUS_MS, isLive, LIVE_BEATS, MAX_STATUS_BODY, type MachineLoad, type MachineStatus } from '@kestrel/agent-contract/connect';
import type { Machine } from '@kestrel/agent-contract/computers';
import { openRecord, sealRecord } from '../account-key.ts';

/** A device's status as the service's device list carries it: the sealed body, and when the service took it. */
export interface DeviceStatusBody {
  body: string;
  at: number;
}

/** The status body for `deviceId`, sealed under the current key; null when it would be longer than the service takes. */
export function sealStatus(key: { adk: Buffer; generation: number }, deviceId: string, load: MachineLoad): string | null {
  const body = `${key.generation}.${sealRecord(key.adk, 'status', deviceId, key.generation, load)}`;
  return body.length <= MAX_STATUS_BODY ? body : null;
}

/** The load a status body says for `deviceId`, or null when it is not one this account sealed for that device. */
export function openStatus(keyFor: (generation: number) => Buffer, deviceId: string, body: string): MachineLoad | null {
  if (body.length > MAX_STATUS_BODY) return null;
  const dot = body.indexOf('.');
  const generation = Number(body.slice(0, dot));
  if (dot < 1 || !Number.isSafeInteger(generation) || generation < 0) return null;
  try {
    return asMachineLoad(openRecord(keyFor(generation), body.slice(dot + 1), 'status', deviceId, generation));
  } catch {
    return null;
  }
}

/** `status` of one device of the service's list: `{ body, at }` with `at` its ISO time, or null for anything else. */
export function deviceStatusOf(value: unknown): DeviceStatusBody | null {
  if (typeof value !== 'object' || value === null) return null;
  const { body, at } = value as { body?: unknown; at?: unknown };
  if (typeof body !== 'string' || body.length === 0 || body.length > MAX_STATUS_BODY || typeof at !== 'string') return null;
  const when = Date.parse(at);
  return Number.isFinite(when) ? { body, at: when } : null;
}

/** One status as the service pushes it (`status` notice, or an entry of the `statuses` snapshot), or null when malformed. */
export function pushedStatusOf(value: unknown): { device: string; status: DeviceStatusBody } | null {
  if (typeof value !== 'object' || value === null) return null;
  const device = (value as { device?: unknown }).device;
  const status = deviceStatusOf(value);
  return typeof device === 'string' && device.length > 0 && status ? { device, status } : null;
}

export interface StatusesDeps {
  /** The account key for a generation; throws when it is not open. */
  keyFor(generation: number): Buffer;
  /** The account's other computers this one counts. */
  computers(): Machine[];
  /** The beat the service named in `welcome`; null when it named none (a service from before status beats). */
  statusMs(): number | null;
  /** What this holder says changed (a computer's status came, went or aged out of `live`). */
  changed(): void;
  now?(): number;
}

/**
 * The account's computers' latest status, held live: replaced by each `status` notice, filled from the `statuses`
 * snapshot on each new socket and from the device list (`GET /devices`) when it is read, and dropped for a device no
 * longer on the list. Never re-reads anything itself.
 */
export class MachineStatuses {
  private held = new Map<string, { load: MachineLoad; at: number }>();

  constructor(private readonly deps: StatusesDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private open(device: string, status: DeviceStatusBody): { load: MachineLoad; at: number } | null {
    const load = openStatus((g) => this.deps.keyFor(g), device, status.body);
    return load ? { load, at: status.at } : null;
  }

  /** A `status` notice: what the device said now replaces what it said before; one that does not open leaves it none. */
  pushed(value: unknown): void {
    const pushed = pushedStatusOf(value);
    if (!pushed) return;
    const opened = this.open(pushed.device, pushed.status);
    if (opened) this.held.set(pushed.device, opened);
    else if (!this.held.delete(pushed.device)) return;
    this.deps.changed();
  }

  /** Statuses from the snapshot after `welcome` or from the device list: each kept where it is newer than what is held. */
  private fill(entries: readonly { device: string; status: DeviceStatusBody }[]): boolean {
    let changed = false;
    for (const { device, status } of entries) {
      const known = this.held.get(device);
      if (known && known.at >= status.at) continue;
      const opened = this.open(device, status);
      if (!opened) continue;
      this.held.set(device, opened);
      changed = true;
    }
    return changed;
  }

  /** The `statuses` snapshot the service sends right after `welcome`. */
  snapshot(notice: Record<string, unknown>): void {
    const list = Array.isArray(notice.statuses) ? notice.statuses : [];
    if (this.fill(list.flatMap((entry) => pushedStatusOf(entry) ?? []))) this.deps.changed();
  }

  /** A read of the device list: fills what it carries, and drops every device no longer on it. */
  took(devices: readonly { id: string; status: DeviceStatusBody | null }[]): void {
    const listed = new Set(devices.map((d) => d.id));
    let changed = false;
    for (const id of [...this.held.keys()]) if (!listed.has(id)) changed = this.held.delete(id) || changed;
    changed = this.fill(devices.flatMap((d) => (d.status ? [{ device: d.id, status: d.status }] : []))) || changed;
    if (changed) this.deps.changed();
  }

  forget(): void {
    if (this.held.size === 0) return;
    this.held = new Map();
    this.deps.changed();
  }

  /** The beat liveness is judged by: the service's, or its default before a `welcome` named one. */
  private beat(): number {
    return this.deps.statusMs() ?? DEFAULT_STATUS_MS;
  }

  /** A device's last status with whether it is live now; null when it has none this computer can open. */
  of(id: string, now = this.now()): MachineStatus | null {
    const last = this.held.get(id);
    return last ? { load: last.load, at: last.at, live: isLive(last.at, now, this.beat()) } : null;
  }

  /** When the next held status stops counting as live, or null when none is live now. */
  nextAgeing(now = this.now()): number | null {
    let next: number | null = null;
    for (const { at } of this.held.values()) {
      const until = at + LIVE_BEATS * this.beat();
      if (until >= now && (next === null || until < next)) next = until;
    }
    return next;
  }

  /** The account's other computers' latest status by id: `{ load, at, live }`, or null when one has none. */
  loads(): Map<string, MachineStatus | null> {
    const now = this.now();
    return new Map(this.deps.computers().map((c) => [c.id, this.of(c.id, now)]));
  }
}

export interface ThrottleDeps {
  /** Pushes the view to the windows. */
  push(): void;
  /** The beat: at most one push per this many milliseconds. */
  beat(): number;
  /**
   * When the next status still live at `now` stops counting as live, or null. `now` is read before the push, so a
   * status the push may have shown live is always followed by one more push once it ages out.
   */
  nextAgeing(now: number): number | null;
  now?(): number;
}

/**
 * Status changes pushed to the windows at most once per beat, however many computers beat in it: the first change
 * goes at once, later ones in the same beat together at its end. After each push one timer is armed for when the
 * next live status ages out, so a computer that falls silent turns not live in the windows without a beat from it.
 */
export class StatusPushThrottle {
  private last: number | null = null;
  private timer: NodeJS.Timeout | null = null;
  private ageing: NodeJS.Timeout | null = null;

  constructor(private readonly deps: ThrottleDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  changed(): void {
    if (this.timer) return;
    const wait = this.last === null ? 0 : this.last + this.deps.beat() - this.now();
    if (wait <= 0) return this.fire();
    this.timer = setTimeout(() => this.fire(), wait);
  }

  private fire(): void {
    this.timer = null;
    // One reading for the push and the next ageing: read again after a slow push, a status shown live there could
    // already count as aged, get no timer, and stay live in the windows.
    const at = this.now();
    this.last = at;
    this.deps.push();
    if (this.ageing) clearTimeout(this.ageing);
    this.ageing = null;
    const next = this.deps.nextAgeing(at);
    if (next === null) return;
    this.ageing = setTimeout(() => {
      this.ageing = null;
      this.changed();
    }, Math.max(0, next - this.now()) + 1);
  }

  stop(): void {
    for (const t of [this.timer, this.ageing]) if (t) clearTimeout(t);
    this.timer = this.ageing = null;
  }
}
