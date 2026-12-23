// "Also ship to" on the pull request workflow card (design/release-lines, approved 2026-12-22): the project's release
// lines as choices of this request, none checked until the person ticks one. The ticks are kept on the workflow's record
// (`backportTargets`, POST /api/release-lines/targets), so they show again after a reload and for a session on another
// computer; once the host says the request merged into the develop branch, the server starts one backport per line and
// the card shows each line's result. Shown only for a project that tracks release lines and a request into its develop
// branch, or once targets were saved.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BackportTargets } from '@kestrel/agent-contract/projects';
import { workflowFinished, type PRWorkflowProgress } from '@kestrel/agent-contract/reviews';
import { openSession } from '../route.ts';
import { act, call } from '../store.ts';
import { hostTerms, type HostKind } from '@kestrel/agent-contract/core';
import { TARGETS_PATH, useReleaseConfig, useReleaseLines } from './client.ts';
import { shipTargets } from './model.ts';

/** The release lines this request can also ship to, or null when it can ship to none (nothing to show). */
export function useShipTargets(projectId: string | null, base: string | undefined): { develop: string; lines: string[] } | null {
  const config = useReleaseConfig(projectId);
  const loaded = useReleaseLines(config?.enabled ? projectId : null).value;
  return useMemo(() => {
    if (!config?.enabled || loaded.state !== 'ready') return null;
    const develop = config.developBranch || loaded.value.find(l => l.develop)?.branch || '';
    if (!develop || (base && base !== develop)) return null;
    const lines = shipTargets(loaded.value).map(l => l.branch);
    return lines.length ? { develop, lines } : null;
  }, [config, loaded, base]);
}

/**
 * What the plan card shows and sends for Also ship to. `edited` is the person's own ticks on this card (undefined until
 * they tick one); `saved` the workflow's record; `targets` the project's lines now (null while loading or unreadable).
 * Untouched, the saved ticks are shown and nothing is sent. Edited, the ticks are sent whenever they differ from what is
 * saved, so Start never goes ahead on a selection the person changed: while the lines are known only lines the project
 * still has are sent, and while they are not the server checks them (and refuses with its reason). Pure.
 */
export function planShip(edited: readonly string[] | undefined, saved: BackportTargets | undefined, targets: { lines: readonly string[] } | null): { shown: string[]; send: string[] | null } {
  const savedLines = saved?.lines ?? [];
  if (edited === undefined) return { shown: [...savedLines], send: null };
  const lines = targets ? edited.filter(line => targets.lines.includes(line)) : [...edited];
  const same = lines.length === savedLines.length && lines.every(l => savedLines.includes(l));
  return { shown: lines, send: same ? null : lines };
}

/** The words for one line's result once the targets have shipped (or why they will not). */
function resultText(line: string, targets: BackportTargets): { text: string; sessionId?: string } {
  const result = targets.results?.[line];
  if (result) return { text: `${line} · ${result.state === 'started' ? 'Backport started' : result.state === 'skipped' ? 'Skipped' : 'Failed'}: ${result.text}`, ...(result.sessionId ? { sessionId: result.sessionId } : {}) };
  if (targets.state === 'shipping') return { text: `${line} · Starting the backport…` };
  if (targets.state === 'cancelled') return { text: `${line} · Not shipped: ${targets.reason ?? 'the workflow ended before merging'}` };
  return { text: `${line} · Waiting for the merge` };
}

/**
 * Also ship to on a pull request workflow card. While the targets can change (none saved, or `pending`) each line is a
 * tick; once they are shipping, done or cancelled each saved line shows its result instead, as the server no longer
 * takes changes.
 */
export function ReleaseShipChoices({ targets, saved, value, change, host }: {
  targets: { develop: string; lines: readonly string[] } | null; saved?: BackportTargets | undefined; value: readonly string[]; change: (lines: string[]) => void; host?: HostKind;
}) {
  const settled = saved && saved.state !== 'pending';
  if (!settled && !targets) return null;
  return (
    <section className="pr-wf-part" aria-label="Also ship to">
      <div className="pr-wf-part-head"><h3>Also ship to</h3></div>
      {settled ? <div className="pr-wf-choices" role="list">
        {saved.lines.map(line => {
          const result = resultText(line, saved);
          return <p key={line} role="listitem" className="form-note">{result.text}{result.sessionId && <> <button type="button" className="link-button" onClick={(e) => openSession(result.sessionId!, e.metaKey || e.ctrlKey)}>Open session</button></>}</p>;
        })}
      </div> : <>
        <div className="pr-wf-choices">
          {targets!.lines.map(line => (
            <label key={line} className="pr-wf-choice">
              <input type="checkbox" checked={value.includes(line)} onChange={e => change(e.target.checked ? [...value, line] : value.filter(l => l !== line))} />
              <span>{line}</span>
            </label>
          ))}
        </div>
        <p className="form-note">After this merges into {targets!.develop}, Kestrel opens a separate {hostTerms(host).long} for each selected branch. Build resolves conflicts first.</p>
      </>}
    </section>
  );
}

/**
 * The same choices on a workflow already under way: a tick is kept on the workflow at once (shown before the answer),
 * and put back with the reason if the server refuses. The saved record replaces the window's choice when it arrives.
 */
export function LiveShipChoices({ sessionId, projectId, progress, host }: { sessionId: string; projectId: string | null; progress: PRWorkflowProgress; host?: HostKind }) {
  const targets = useShipTargets(projectId, progress.base);
  const saved = progress.backportTargets;
  const savedLines = saved?.lines ?? NO_LINES;
  // A tick still on its way belongs to one workflow: the sidebar reuses this for another, which never sees it.
  const identity = `${sessionId}\n${progress.id ?? ''}`;
  const [asked, setAsked] = useState<PendingTicks | null>(null);
  const writes = useRef(0);
  const savedKey = savedLines.join('\n');
  useEffect(() => setAsked(null), [savedKey, identity]);
  const value = pendingFor(asked, identity) ?? savedLines;
  const change = (lines: string[]) => {
    const workflowId = progress.id;
    if (!workflowId) return;
    const write = ++writes.current;
    setAsked({ identity, lines, write });
    void act(() => call(TARGETS_PATH, { method: 'POST', body: JSON.stringify({ sessionId, workflowId, lines }) })).then(answer => {
      // Only the newest write for this workflow puts the saved ticks back when refused.
      if (answer === undefined) setAsked(now => (now && now.identity === identity && now.write === write ? null : now));
    });
  };
  // Nothing to offer once the request merged without targets, or for a workflow that has ended.
  if (!saved && (progress.mergedAt || workflowFinished(progress))) return null;
  return <ReleaseShipChoices targets={targets} saved={saved} value={value} change={change} {...(host ? { host } : {})} />;
}

/** Ticks sent and not yet saved, for the one workflow they were made on. */
export interface PendingTicks {
  identity: string;
  lines: readonly string[];
  write: number;
}

/** The pending ticks to show for the workflow `identity`, or null to show what is saved. Pure. */
export const pendingFor = (asked: PendingTicks | null, identity: string): readonly string[] | null => (asked && asked.identity === identity ? asked.lines : null);

const NO_LINES: readonly string[] = [];
