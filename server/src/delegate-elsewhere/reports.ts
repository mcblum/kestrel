// Reports crossing to another computer (worker-nodes.md section 11, "As built"): what a session's turn end tells a
// session on another computer, as its delegate parent, a session that asked it for work (`ask_session`) or one that
// waits on it (`wait_for`). One path for all three. On the computer the session runs on, the report is written down
// first (the record's outbox, through the Persistence facade) and then sent as `session.report`; it is taken off only
// once that computer answered. One that could not be sent stays and is sent again when that computer can next be
// asked: when Kestrel Connect's link comes up, when heads from that computer are read (it is awake), at start, and
// with the next report. Never on a timer. That computer delivers each report id once, so sending again is safe.
import type { ReportBody } from '@kestrel/agent-contract/delegation';
import { randomUUID } from 'node:crypto';
import type { Workspace } from '../workspace.ts';
import { NOBODY_TO_TELL, withHeld, withoutHeld, type HeldReport, type ReportAs } from '@kestrel/agent-contract/delegation';
import type { Machine } from '@kestrel/agent-contract/computers';
import type { ElsewherePort } from './port.ts';
import type { HeldFunnel } from '@kestrel/held';
import type { Background } from '../background/registry.ts';
import { Runner } from '../background/runner.ts';
import { designOut, type DesignResult, type DesignShot } from '@kestrel/agent-contract/reviews';
import type { ReportedBranch } from '@kestrel/agent-contract/delegation';

export interface ReportsDeps {
  /** The server's background registry (workspace.background); absent in a test of this alone. */
  registry?: Background | null;
  workspace: Pick<Workspace, 'elsewhere' | 'updateElsewhere'>;
  port: () => ElsewherePort | null;
  /** The funnel each report, picture and release is asked through (@kestrel/held), of the computer it is for. */
  held: () => Pick<HeldFunnel, 'attempt'>;
  /** A line in the reporting session's own conversation when the other computer refused its report to its parent. */
  notice: (sessionId: string, text: string, level: 'warning') => void;
  now?: () => number;
  /** A design screenshot's bytes on this computer (a file the designer handed over, or one carried here); null when gone. */
  shotBytes?: (shot: DesignShot) => Buffer | null;
  /** Designs of a report the other computer did not expect: kept with the session it was about, for its next report. */
  designsBack?: (sessionId: string, results: readonly DesignResult[]) => Promise<void>;
  /** This computer's name, which a carried design result names as where it ran. */
  here?: () => string;
}

/** Who a report is for: a session on another computer, and in which relation. */
export interface ReportTo {
  folded?: true;
  sessionId: string;
  title: string;
  machine: Machine;
  as: ReportAs;
  /** Its wait that ends with this report, when it had one. */
  waitId?: string;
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
  async send(...report: Parameters<ElsewhereReports['keep']>): Promise<void> {
    await this.keep(...report);
    await this.flush();
  }

  /** Holds it alone: stored when this resolves, from where it is sent until that computer answers, a restart between or not. */
  async keep(fromId: string, to: ReportTo, text: string, design: readonly DesignResult[] = [], record = false, reportBody?: ReportBody, asks: readonly string[] = [], branch?: ReportedBranch, id: string = randomUUID()): Promise<void> {
    const report: HeldReport = { id, fromId, toId: to.sessionId, machine: to.machine, as: to.as, text, ...(branch ? { branch } : {}), ...(reportBody ? { reportBody } : {}), ...(record ? { completion: 'record' } : {}), ...(asks.length ? { asks: [...asks] } : {}), ...(to.waitId ? { waitId: to.waitId } : {}), at: (this.deps.now ?? Date.now)(), ...(design.length ? { design: [...design] } : {}) };
    await this.deps.workspace.updateElsewhere((r) => withHeld(r, report));
  }

  /** Holds the user's feedback for the session on another computer that started `fromId`; written down when this resolves, sent behind it. */
  async holdFeedback(fromId: string, to: { id: string; machine: Machine }, text: string, wake: boolean, noticeIn: string): Promise<void> {
    const report: HeldReport = { id: randomUUID(), fromId, toId: to.id, machine: to.machine, as: 'feedback', text, noticeIn, ...(wake ? {} : { completion: 'record' }), at: (this.deps.now ?? Date.now)() };
    await this.deps.workspace.updateElsewhere((r) => withHeld(r, report));
    void this.flush();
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
    const record = await this.deps.workspace.elsewhere();
    return record.outbox.some((r) => r.machine.id === machine) || !!record.releases?.some((r) => r.machine === machine);
  }

  /**
   * What Design parts drew, as it goes with the report: their screenshots sent ahead into a draft there, as a start's
   * pictures are (`session.attach`, never held), and each result with its texts' key shapes left out (`designOut`).
   * When one there is cannot go, none of that result's go, and the card there says where they are. 'asleep' when that
   * computer did not answer at all: the report waits for the next try.
   */
  private async designAhead(held: Pick<HeldFunnel, 'attempt'>, machineId: string, results: readonly DesignResult[]): Promise<{ design: DesignResult[]; draftId?: string } | 'asleep'> {
    const here = this.deps.here?.() ?? 'another computer';
    const draftId = randomUUID();
    let sent = 0;
    const design: DesignResult[] = [];
    for (const result of results) {
      const shots: DesignShot[] = [];
      let gone = 0;
      for (const shot of result.shots) {
        const bytes = this.deps.shotBytes?.(shot) ?? null;
        // A picture gone from disk goes alone: the rest are still the design, and the card says how many are missing.
        if (!bytes) {
          gone += 1;
          continue;
        }
        const type = /\.svg$/i.test(shot.name) ? 'image/svg+xml' : /\.jpe?g$/i.test(shot.name) ? 'image/jpeg' : /\.gif$/i.test(shot.name) ? 'image/gif' : /\.webp$/i.test(shot.name) ? 'image/webp' : 'image/png';
        const answer = await held.attempt('session.attach', { draftId, name: shot.name, mediaType: type, data: bytes.toString('base64') }, { at: machineId });
        if (!answer.ok && !answer.reached) return 'asleep';
        const id = answer.ok ? (answer.result as { id?: unknown } | null)?.id : undefined;
        if (typeof id !== 'string') break;
        // Named by the draft's id there; the receiving computer puts it with the session it claims it for.
        shots.push({ ...shot, kind: 'attachment', ref: id });
      }
      const all = shots.length + gone === result.shots.length;
      sent += all ? shots.length : 0;
      design.push(designOut(result, here, all ? shots : [], all ? gone : result.shots.length));
    }
    return sent > 0 ? { design, draftId } : { design };
  }

  private async flushOnce(): Promise<void> {
    if (!this.deps.port()) return;
    const held = this.deps.held();
    const { outbox, releases } = await this.deps.workspace.elsewhere();
    for (const { machine, childId, foldId, side } of releases ?? []) {
      const answer = await held.attempt('session.detachFold', { childId, foldId, side }, { at: machine });
      if (answer.ok || answer.reached) {
        await this.deps.workspace.updateElsewhere((r) => ({ ...r, releases: r.releases?.filter((item) => item.foldId !== foldId) }));
      }
    }
    const asleep = new Set<string>();
    for (const report of outbox) {
      if (asleep.has(report.machine.id)) continue;
      const carried = report.design?.length ? await this.designAhead(held, report.machine.id, report.design) : null;
      if (carried === 'asleep') {
        asleep.add(report.machine.id);
        continue;
      }
      const args = { reportId: report.id, fromId: report.fromId, toId: report.toId, as: report.as, text: report.text, ...(report.completion ? { completion: report.completion } : {}), ...(carried ? carried : {}) };
      const extras: Record<string, unknown> = { ...(report.reportBody ? { reportBody: report.reportBody } : {}), ...(report.asks?.length ? { asks: report.asks } : {}), ...(report.waitId ? { waitId: report.waitId } : {}), ...(report.branch ? { branch: report.branch } : {}) };
      const ask = (body: Record<string, unknown>) => held.attempt('session.report', body as never, { at: report.machine.id });
      let answer = await ask({ ...args, ...extras });
      // Older computers reject unknown request fields before delivering anything: sent again without each they name.
      for (let tries = Object.keys(extras).length; tries > 0 && !answer.ok; tries -= 1) {
        const unknown = Object.keys(extras).find((field) => !answer.ok && answer.reason === `session.report takes no ${field}.`);
        if (!unknown) break;
        delete extras[unknown];
        answer = await ask({ ...args, ...extras });
      }
      // Not reached, or taken but not yet kept there (a design's card could not be saved): kept for the next try, and
      // nothing more is sent to that computer now.
      if ((!answer.ok && !answer.reached) || (answer.ok && (answer.result as { retry?: unknown } | null)?.retry === true)) {
        asleep.add(report.machine.id);
        continue;
      }
      // The designs of a report nobody there expected (an ask taken back meanwhile, say) go with the session's next one.
      // Refused for any other reason, they would only have that report refused too: that is said instead.
      if (!answer.ok && report.design?.length) {
        if (answer.reason === NOBODY_TO_TELL && this.deps.designsBack) {
          try {
            await this.deps.designsBack(report.fromId, report.design);
          } catch (error) {
            console.error('[kestrel] could not keep the designs of a refused report; it is held and tried again', report.fromId, error);
            continue;
          }
        } else if (report.as !== 'parent') this.deps.notice(report.fromId, `${report.machine.name} did not take the design screenshots of this session: ${answer.reason}`, 'warning');
      }
      // Refused there (that session is gone, or no longer expects it): said where it matters, a child's report to its parent.
      if (!answer.ok && report.as === 'parent') this.deps.notice(report.fromId, `${report.machine.name} did not take this session's report to the session that started it: ${answer.reason}`, 'warning');
      if (!answer.ok && report.as === 'feedback') this.deps.notice(report.noticeIn ?? report.fromId, `Your feedback reached the session it was for, but the session on ${report.machine.name} that started it could not be told: ${answer.reason}`, 'warning');
      await this.deps.workspace.updateElsewhere((r) => withoutHeld(r, report.id));
    }
  }
}
