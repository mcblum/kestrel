// Only the dispatching computer supervises its delegated rows. A cached head is
// evidence of the last state, never evidence that the process was killed.
import type { Workspace } from '../workspace.ts';
import type { HeldFunnel } from '@kestrel/held';
import { Runner } from '../background/runner.ts';
import { lostWorkerNote } from '@kestrel/agent-contract/shared/delegate-elsewhere';

const TICK_MS = 60_000;
const PROBE_MS = 5 * 60_000;
interface ObservedTurn {
  revision: number;
  heardAt: number;
  probeAt: number;
}

export function watchDelegates(workspace: Pick<Workspace, 'account' | 'sessionTimeoutMinutes' | 'elsewhere' | 'updateElsewhere' | 'background'>, held: Pick<HeldFunnel, 'attempt'>, notify: (id: string, text: string, level: 'info' | 'warning') => Promise<void>, connected: () => boolean) {
  const observed = new Map<string, ObservedTurn>();
  let closed = false;
  let epoch = 0;
  let lastTick = Date.now();
  const reset = () => { epoch++; observed.clear(); };
  const runner = new Runner({
    name: 'delegated-turn-timeouts', failure: 'could not check delegated turns', registry: workspace.background,
    pass: async () => {
      const started = epoch;
      const currentPass = () => !closed && connected() && started === epoch && Date.now() - lastTick < 2 * TICK_MS;
      if (!currentPass()) return;
      const { children } = await workspace.elsewhere();
      if (!children.length) { observed.clear(); return; }
      const heads = new Map((await workspace.account.heads()).map(head => [head.id, head]));
      const active = new Set<string>();
      let fallbackMinutes: number | undefined;
      for (const child of children) {
        if (!currentPass()) return;
        const head = heads.get(child.childId);
        if (!head || head.state !== 'running' || head.runsOn !== child.machine.id) continue;
        active.add(head.id);
        const minutes = child.timeoutMinutes ?? (fallbackMinutes ??= await workspace.sessionTimeoutMinutes());
        if (!currentPass()) return;
        const timeoutMs = minutes * 60_000;
        const probeMs = Math.min(PROBE_MS, timeoutMs);
        const now = Date.now();
        const expired = child.timedOutActivityAt === head.lastActivityAt;
        let turn = observed.get(head.id);
        if (!turn || turn.revision !== head.updatedAt) {
          turn = { revision: head.updatedAt, heardAt: now, probeAt: expired ? now : now + probeMs };
          observed.set(head.id, turn);
        }
        if (now < turn.probeAt) continue;
        turn.probeAt = now + probeMs;
        const answer = await held.attempt('session.checkTurn', { sessionId: head.id });
        if (!currentPass()) return;
        if (answer.ok || answer.reached) {
          turn.heardAt = Date.now();
          if (expired && answer.ok && (answer.result as { active?: boolean } | null)?.active === true) {
            const recovered = await workspace.updateElsewhere(record => {
              const matching = record.children.find(c => c.childId === head.id && c.parentId === child.parentId && c.machine.id === head.runsOn && c.timedOutActivityAt === head.lastActivityAt);
              if (!matching) return null;
              const { timedOutActivityAt, ...resumed } = matching;
              return { ...record, children: record.children.map(c => c === matching ? resumed : c) };
            });
            if (recovered) await notify(child.parentId, `“${head.title}” is still running on ${child.machine.name}. The earlier timeout was caused by a lost connection.`, 'info');
          }
          continue;
        }
        if (expired) continue;
        const deadline = turn.heardAt + timeoutMs;
        if (now < deadline) {
          turn.probeAt = Math.min(turn.probeAt, deadline);
          continue;
        }
        const current = await workspace.account.head(head.id);
        if (current?.state !== 'running' || current.updatedAt !== head.updatedAt) continue;
        const saved = await workspace.updateElsewhere(record => {
          if (!currentPass() || !record.children.some(c => c.childId === head.id && c.parentId === child.parentId && c.machine.id === head.runsOn && c.timedOutActivityAt !== head.lastActivityAt)) return null;
          return { ...record, children: record.children.map(c => c.childId === head.id ? { ...c, timedOutActivityAt: head.lastActivityAt, timeoutMinutes: minutes } : c) };
        });
        if (saved) await notify(child.parentId, `“${head.title}” timed out. ${lostWorkerNote(child.machine.name, minutes)}`, 'warning');
      }
      for (const id of observed.keys()) if (!active.has(id)) observed.delete(id);
    },
  });
  const timer = setInterval(() => {
    const now = Date.now();
    // Sleep can suspend both the link callbacks and the interval.
    if (!connected() || now - lastTick >= 2 * TICK_MS || now < lastTick) reset();
    lastTick = now;
    if (connected()) void runner.run();
  }, TICK_MS).unref();
  return { reset, close() { closed = true; clearInterval(timer); void runner.close(); } };
}
