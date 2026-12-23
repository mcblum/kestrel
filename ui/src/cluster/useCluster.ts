// What Overview → Cluster draws, read from the store: the account's computers as Kestrel Connect's view carries them
// (`connect.devices`, each with its last status beat), their running sessions from the account heads (`runsOn`; this
// computer's own have none) and whether each takes work, by what it last published (`machineOffers`; this computer's on
// its own row). The rules are computers/cluster.ts; nothing here fetches.
import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { clusterComputers, type ClusterComputer } from '@kestrel/agent-contract/computers';
import type { ConnectDevice } from '@kestrel/agent-contract/connect';
import { takesWorkOf } from '@kestrel/agent-contract/delegation';
import { DEFAULT_STATUS_MS } from '@kestrel/agent-contract/connect';
import { useApp, type AppState } from '../store.ts';
import '../connectStore.ts';

const NO_DEVICES: readonly ConnectDevice[] = [];

export interface ClusterData {
  computers: readonly ClusterComputer[];
  /** This window has lost its own connection (to its server, or its server's to Kestrel Connect): readings are the last ones. */
  paused: boolean;
  /** Connect is off or signed out: there is no account to draw. */
  noAccount: boolean;
  statusMs: number;
}

/** Running sessions by the computer they run on; this computer's own (no `runsOn`) under its id. */
function runningBy(s: AppState, hereId: string | null): string {
  const counts = new Map<string, number>();
  for (const session of s.workspace?.sessions ?? []) {
    if (session.state !== 'running') continue;
    const at = session.runsOn ?? hereId;
    if (at) counts.set(at, (counts.get(at) ?? 0) + 1);
  }
  return [...counts].map(([id, n]) => `${id}\t${n}`).join('\n');
}

export function useClusterData(): ClusterData {
  const link = useApp((s) => s.connect?.link.state ?? 'off');
  const live = useApp((s) => s.connection === 'live');
  const pushed = useApp((s) => s.connect?.devices ?? NO_DEVICES);
  const pushedMs = useApp((s) => s.connect?.statusMs ?? DEFAULT_STATUS_MS);
  // The last connected view, kept by the store on every push whichever tab was open (connectStore.ts `lastSeenOf`).
  const lastSeen = useApp((s) => s.connectLastSeen);
  const connected = live && link === 'connected';
  const noAccount = live && link === 'off';
  const kept = noAccount ? null : lastSeen;
  const devices = connected ? pushed : (kept?.devices ?? NO_DEVICES);
  const statusMs = connected ? pushedMs : (kept?.statusMs ?? DEFAULT_STATUS_MS);

  const hereId = devices.find((d) => d.here)?.id ?? null;
  const running = useApp((s) => runningBy(s, hereId));
  const others = devices.filter((d) => !d.here);
  const published = useApp(useShallow((s) => others.map((d) => s.machineOffers[d.id]?.offers)));
  const publishedKey = published.map((p) => (p ? JSON.stringify(p) : '')).join('\n');

  const computers = useMemo(() => {
    const counts = new Map(running ? running.split('\n').map((line) => { const [id, n] = line.split('\t'); return [id!, Number(n)] as const; }) : []);
    const offers = new Map(others.map((d, i) => [d.id, published[i]] as const));
    return clusterComputers({
      devices,
      running: counts,
      takesWork: (d) => (d.here ? (d.takesWork ?? 'unknown') : takesWorkOf(d.name, offers.get(d.id)).takesWork),
    });
    // `others` and `published` follow `devices` and `publishedKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices, running, publishedKey]);

  return { computers, paused: !connected && !noAccount, noAccount, statusMs };
}

/** The time now, moving on every `ms` while the view is open, so report ages and offline turns keep up. */
export function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}
