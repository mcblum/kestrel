// Reports crossing to another computer (worker-nodes.md section 11, "As built"): what a session's turn end tells a
// session on another computer, as its delegate parent, a session that asked it for work (`ask_session`) or one that
// waits on it (`wait_for`). One path for all three. On the computer the session runs on, the report is written down
// first (the record's outbox, through the Persistence facade) and then sent as `session.report`; it is taken off only
// once that computer answered. One that could not be sent stays and is sent again when that computer can next be
// asked: when Kestrel Connect's link comes up, when heads from that computer are read (it is awake), at start, and
// with the next report. Never on a timer. That computer delivers each report id once, so sending again is safe.
import { randomUUID } from 'node:crypto';
import type { Workspace } from '../workspace.ts';
import { withHeld, withoutHeld, type HeldReport, type ReportAs } from '../shared/delegate-elsewhere.ts';
import type { Machine } from '../shared/machines.ts';
import type { ElsewherePort } from './port.ts';
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';

export interface ReportsDeps {
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  workspace: Pick<Workspace, 'elsewhere' | 'updateElsewhere'>;
  port: () => ElsewherePort | null;
  /** A line in the reporting session's own conversation when the other computer refused its report to its parent. */
  notice: (sessionId: string, text: string, level: 'warning') => void;
  now?: () => number;
}

/** Who a report is for: a session on another computer, and in which relation. */
export interface ReportTo {
  sessionId: string;
  title: string;
  machine: Machine;
  as: ReportAs;
}

export class ElsewhereReports {
  /** One flush at a time; one asked for during one runs after it. */
  private readonly runner: Runner;

  constructor(private readonly deps: ReportsDeps) {
    this.runner = new Runner({
      name: 'elsewhere-reports',
      failure: 'could not send held reports',
      pass: () => this.flushOnce(),
      onError: (error) => console.error('[kestrel] could not send held reports', error),
      registry: deps.registry ?? null,
    });
  }

  /** Holds a report about `fromId` for a session on another computer, then tries to send every held report. */
  async send(fromId: string, to: ReportTo, text: string): Promise<void> {
    const report: HeldReport = { id: randomUUID(), fromId, toId: to.sessionId, machine: to.machine, as: to.as, text, at: (this.deps.now ?? Date.now)() };
    await this.deps.workspace.updateElsewhere((r) => withHeld(r, report));
    await this.flush();
  }

  /** Sends every held report now; one at a time, and a call while one runs makes it run once more after. Never rejects: a failure is logged. */
  flush(): Promise<void> {
    return this.runner.run();
  }

  /** Resolves when no flush is running or queued. */
  settled(): Promise<void> {
    return this.runner.settled();
  }

  /** Whether reports are held for `machine`: heads read from it mean it is awake. */
  async heldFor(machine: string): Promise<boolean> {
    return (await this.deps.workspace.elsewhere()).outbox.some((r) => r.machine.id === machine);
  }

  private async flushOnce(): Promise<void> {
    const port = this.deps.port();
    if (!port) return;
    const { outbox } = await this.deps.workspace.elsewhere();
    const asleep = new Set<string>();
    for (const report of outbox) {
      if (asleep.has(report.machine.id)) continue;
      const answer = await port.ask(report.machine.id, 'session.report', { reportId: report.id, fromId: report.fromId, toId: report.toId, as: report.as, text: report.text });
      // Not reached: kept for the next try, and nothing more is sent to that computer now.
      if (!answer.ok && !answer.reached) {
        asleep.add(report.machine.id);
        continue;
      }
      // Refused there (that session is gone, or no longer expects it): said where it matters, a child's report to its parent.
      if (!answer.ok && report.as === 'parent') this.deps.notice(report.fromId, `${report.machine.name} did not take this session's report to the session that started it: ${answer.reason}`, 'warning');
      await this.deps.workspace.updateElsewhere((r) => withoutHeld(r, report.id));
    }
  }
}
