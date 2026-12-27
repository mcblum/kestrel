// Overview → Cluster (design/cluster, approved 2026-12-21): every computer of the account with its last status beat
// (connect/machine-load.ts), its running sessions and whether it takes work, in one order that is the same on every
// computer and in a browser. Pure and browser-safe: the window builds its map and table from these rules.
import type { ConnectDevice } from '../connect/connect.ts';
import { isComputerKind } from '../connect/connect.ts';
import type { MachineStatus } from '../connect/machine-load.ts';

/** CPU or memory at or above this share is a high reading, shown before anything else. */
export const HIGH_SHARE = 0.9;
/** CPU below this share, with no running session, is idle. */
export const IDLE_CPU_SHARE = 0.1;
/** Above this many computers the map is drawn compact. */
export const MAP_COMPACT_ABOVE = 8;

export type ClusterState = 'high-cpu' | 'high-memory' | 'idle' | 'online' | 'offline' | 'no-status';

/** What the state is called in the table and the map. */
export const CLUSTER_STATE_LABEL: Readonly<Record<ClusterState, string>> = {
  'high-cpu': 'High CPU',
  'high-memory': 'High memory',
  idle: 'Idle',
  online: 'Online',
  offline: 'Offline',
  'no-status': 'No status',
};

/** How a state is drawn: a recent report, pressure, or no current report. */
export type ClusterTone = 'live' | 'high' | 'quiet';

export const toneOf = (state: ClusterState): ClusterTone =>
  state === 'high-cpu' || state === 'high-memory' ? 'high' : state === 'offline' || state === 'no-status' ? 'quiet' : 'live';

/** Whether a computer takes work: from what it last published, or unknown while it has published nothing. */
export type TakesWork = boolean | 'unknown';

export interface ClusterComputer {
  id: string;
  name: string;
  kind: 'desktop' | 'node';
  here: boolean;
  state: ClusterState;
  /** Whole percentages, from its last status; null with none. */
  cpu: number | null;
  memory: number | null;
  /** The cores it may use, and how many of them are busy in whole cores (0: less than one). */
  cores: number | null;
  coresBusy: number | null;
  /** Physical memory in whole gigabytes, from its last status. */
  memoryGB: number | null;
  /** When the service took its last status, or null when it has sent none. */
  at: number | null;
  /** Its running sessions. */
  sessions: number;
  takesWork: TakesWork;
}

/** The state of a computer from its last status and its running sessions: high before idle, idle before online. */
export function clusterState(beat: MachineStatus | null | undefined, running: number): ClusterState {
  if (!beat) return 'no-status';
  if (!beat.live) return 'offline';
  if (beat.load.cpu >= HIGH_SHARE) return 'high-cpu';
  if (memoryShare(beat) >= HIGH_SHARE) return 'high-memory';
  if (beat.load.cpu < IDLE_CPU_SHARE && running === 0) return 'idle';
  return 'online';
}

const memoryShare = (beat: MachineStatus): number => 1 - beat.load.memAvailable / beat.load.memTotal;

/**
 * Busy cores, rounded to whole ones; below a high CPU never all of them, so a full count never sits beside a calm state.
 * `cores` is a fractional quota rounded up, so under one the count may be over by less than a core.
 */
const busyCores = (cpu: number, cores: number): number =>
  Math.min(cpu >= HIGH_SHARE ? cores : cores - 1, Math.round(cpu * cores));

/** "2 of 4", "<1 of 4" when less than one core is busy, or null before a first report. */
export const coresInUse = ({ cores, coresBusy }: Pick<ClusterComputer, 'cores' | 'coresBusy'>): string | null =>
  cores === null || coresBusy === null ? null : `${coresBusy === 0 ? '<1' : coresBusy} of ${cores}`;

/** Names compared the same way on every computer, whatever its language; ids settle equal names. */
export const byClusterOrder = (a: Pick<ConnectDevice, 'id' | 'name'>, b: Pick<ConnectDevice, 'id' | 'name'>): number =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface ClusterInputs {
  devices: readonly ConnectDevice[];
  /** Running sessions by computer id. */
  running: ReadonlyMap<string, number>;
  takesWork(device: ConnectDevice): TakesWork;
}

/** The account's computers (desktops and worker nodes in the keyring; never a phone), in the cluster order. */
export function clusterComputers({ devices, running, takesWork }: ClusterInputs): ClusterComputer[] {
  return devices
    .filter((d): d is ConnectDevice & { kind: 'desktop' | 'node' } => d.inAccount && isComputerKind(d.kind))
    .slice()
    .sort(byClusterOrder)
    .map((d) => {
      const beat = d.beat ?? null;
      const sessions = running.get(d.id) ?? 0;
      return {
        id: d.id,
        name: d.name,
        kind: d.kind,
        here: d.here,
        state: clusterState(beat, sessions),
        cpu: beat ? Math.round(beat.load.cpu * 100) : null,
        memory: beat ? Math.round(memoryShare(beat) * 100) : null,
        cores: beat?.load.cores ?? null,
        coresBusy: beat ? busyCores(beat.load.cpu, beat.load.cores) : null,
        memoryGB: beat ? Math.round(beat.load.memTotal / 2 ** 30) : null,
        at: beat?.at ?? null,
        sessions,
        takesWork: takesWork(d),
      };
    });
}

/** How long ago a report came: "3s ago", "18m ago", "2h ago", "4d ago", or "Never". */
export function reportAge(at: number | null, now: number): string {
  if (at === null) return 'Never';
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/** The line under a computer on the map: its state and the reading that matters, or its last report's age. */
export function mapLine(c: ClusterComputer, now: number): string {
  if (c.state === 'no-status') return CLUSTER_STATE_LABEL['no-status'];
  if (c.state === 'offline') return `Offline · ${reportAge(c.at, now)}`;
  if (c.state === 'high-memory') return `High memory · ${c.memory}%`;
  const label = c.state === 'online' && c.takesWork === false ? 'Not taking work' : CLUSTER_STATE_LABEL[c.state];
  return `${label} · ${c.cpu}% CPU`;
}

/** What a computer is, with its size when it has reported one: "Worker · 16 cores · 64 GB". */
export function computerFacts(c: ClusterComputer): string {
  const kind = c.kind === 'node' ? 'Worker' : 'Desktop';
  return c.cores === null ? kind : `${kind} · ${c.cores} cores · ${c.memoryGB} GB`;
}

export interface ClusterCounts {
  total: number;
  online: number;
  offline: number;
  noStatus: number;
}

export function clusterCounts(computers: readonly ClusterComputer[]): ClusterCounts {
  const offline = computers.filter((c) => c.state === 'offline').length;
  const noStatus = computers.filter((c) => c.state === 'no-status').length;
  return { total: computers.length, online: computers.length - offline - noStatus, offline, noStatus };
}

/** "4 online · 1 offline · 1 without status", leaving out the parts that are none. */
export const countsLine = ({ online, offline, noStatus }: ClusterCounts): string =>
  [`${online} online`, offline ? `${offline} offline` : '', noStatus ? `${noStatus} without status` : ''].filter(Boolean).join(' · ');

/** The note under the table: the cadence, then what offline and no status mean when the table shows them. */
export function clusterFootnote({ offline, noStatus }: ClusterCounts, statusMs: number): string {
  return [
    `Reports every ${Math.round(statusMs / 1000)} seconds.`,
    offline ? 'Offline computers show their last readings.' : '',
    noStatus ? 'No status means no report has arrived.' : '',
  ].filter(Boolean).join(' ');
}
