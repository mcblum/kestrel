// The one copy of each agent account's plan usage this server holds (issue 80; shared/plan-usage.ts).
// Filled from what sessions' agents report (the `limits` event) and from asking each agent once when
// Kestrel starts (the runtime's `askPlanUsage`, which runs no turn), merged, and pushed whole to every
// window only when what a window would draw changed, or when the copy's as-of time has fallen well
// behind: a burst of reports during a turn is at most one push, and none when the figures stand.
// Nothing here asks an agent or polls. The copy is also kept as one small named setting, written when
// it is pushed, so a restart shows the last figures (with when they were reported) until newer arrive.
import type { Agent } from '@kestrel/agent-contract/model';
import { asPlanUsageView, mergePlanUsage, sameShown, scopedUsage, type PlanUsage, type PlanUsageView } from '@kestrel/agent-contract/shared/plan-usage';
import { memorySettings, type SettingStore } from './suggestions/prefs.ts';

/** An unchanged report still moves the pushed as-of time when the last push is this old, so "Reported 14:05" does not mislead. */
export const AS_OF_REFRESH_MS = 10 * 60_000;

export const PLAN_USAGE_KEY = 'plan-usage';

export class PlanUsageStore {
  private current: PlanUsageView = {};
  private readonly listeners = new Set<(view: PlanUsageView) => void>();
  private readonly store: SettingStore;
  private writes: Promise<unknown> = Promise.resolve();
  /** Resolves once the copy kept from the last run has been read. */
  readonly loaded: Promise<void>;

  constructor(opts: { settings?: SettingStore } = {}) {
    this.store = opts.settings ?? memorySettings();
    this.loaded = this.store.getSetting(PLAN_USAGE_KEY).then(
      (raw) => this.restore(raw),
      (error) => console.error('[kestrel] could not read the kept plan usage', error),
    );
  }

  /** Every agent's last report, as pushed. Unchanged agents keep their identity. */
  view(): PlanUsageView {
    return this.current;
  }

  /** One report from an agent. True when it changed what is pushed (and listeners were told). */
  note(agent: Agent, update: PlanUsage): boolean {
    const before = this.current[agent] ?? null;
    const next = mergePlanUsage(before, update);
    if (before && sameShown(before, next) && next.at - before.at < AS_OF_REFRESH_MS) return false;
    this.changed({ ...this.current, [agent]: next });
    this.keep();
    return true;
  }

  onChange(listener: (view: PlanUsageView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Resolves once everything noted so far has been written. */
  saved(): Promise<void> {
    return this.writes.then(() => undefined);
  }

  /** The last run's copy, for every agent that has not reported since this one started. */
  private restore(raw: string | null): void {
    if (!raw) return;
    let kept: PlanUsageView;
    try {
      // A copy kept before windows said their model line has it worked out, so routing does not count one line against another.
      kept = Object.fromEntries(Object.entries(asPlanUsageView(JSON.parse(raw))).map(([agent, usage]) => [agent, scopedUsage(usage)]));
    } catch {
      return;
    }
    const next = { ...kept, ...this.current };
    if (Object.keys(next).length !== Object.keys(this.current).length) this.changed(next);
  }

  private changed(view: PlanUsageView): void {
    this.current = view;
    for (const listener of this.listeners) listener(view);
  }

  /** Writes the copy as it stands, one write after another; a failure is logged and costs only the kept copy. */
  private keep(): void {
    this.writes = this.writes
      .then(() => this.loaded)
      .then(() => this.store.putSetting(PLAN_USAGE_KEY, JSON.stringify(this.current)))
      .catch((error) => console.error('[kestrel] could not keep the plan usage', error));
  }
}
