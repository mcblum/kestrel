import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, type Workflow } from '@kestrel/agent-contract/shared/workflow';
import { workflowPicture, type WorkflowPicture } from './workflow-flow.ts';

const known = { roles: BUILT_IN_ROLES, agents: [] };
const define = (raw: Record<string, unknown>): Workflow => {
  const parsed = parseWorkflow(raw, known);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};
const session = (to: unknown[], prompt = 'Do it.') => ({ does: { role: 'build' }, prompt, to });
const way = (stage: string, when = '') => ({ stage, when });

/** Each stop lies in its own row, in order, and every edge starts and ends at the rows of its stages. */
function holdsToRows(p: WorkflowPicture): void {
  const row = new Map(p.rows.map((r, i) => [r.id, i]));
  for (const r of p.rows) {
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x).toBeLessThanOrEqual(1);
  }
  for (const e of p.edges) {
    expect(e.points.length).toBeGreaterThanOrEqual(2);
    expect(Math.abs(e.points[0]!.y - (row.get(e.from)! + 0.5))).toBeLessThan(0.5);
    expect(Math.abs(e.points.at(-1)!.y - (row.get(e.to)! + 0.5))).toBeLessThan(0.5);
  }
}

describe('workflowPicture', () => {
  it('draws a line as one straight rail, every edge forward', () => {
    const p = workflowPicture(define({ name: 'Line', stages: { a: session([way('b')]), b: session([way('c')]), c: session([way('end')]) } }));
    expect(p.rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(new Set(p.rows.map((r) => r.x)).size).toBe(1);
    expect(p.edges.map((e) => [e.from, e.to, e.kind])).toEqual([['a', 'b', 'forward'], ['b', 'c', 'forward']]);
    expect(p.rows[2]!.ways).toEqual([{ to: 'end', name: null, when: '', back: false }]);
    holdsToRows(p);
  });

  it('draws a branch beside the rail, its two ways marked branch', () => {
    const p = workflowPicture(define({ name: 'Branch', stages: { triage: session([way('plan', 'Design decisions remain.'), way('build', 'The fix is small.')]), plan: session([way('build')]), build: session([way('end')]) } }));
    expect(p.edges.filter((e) => e.from === 'triage').map((e) => e.kind)).toEqual(['branch', 'branch']);
    expect(p.rows[1]!.x).not.toBe(p.rows[0]!.x);
    holdsToRows(p);
  });

  it('draws a loop as a dashed return to the earlier stage', () => {
    const p = workflowPicture(define({ name: 'Loop', stages: { build: session([way('review')]), review: session([way('end', 'It passed.'), way('build', 'Findings need a fix.')]) } }));
    const back = p.edges.find((e) => e.from === 'review' && e.to === 'build')!;
    expect(back.kind).toBe('return');
    expect(back.points[0]!.y).toBeGreaterThan(back.points.at(-1)!.y);
    expect(p.rows[1]!.ways.map((w) => w.back)).toEqual([false, true]);
    holdsToRows(p);
  });

  it('marks a gate by its kind, its choices as branches', () => {
    const p = workflowPicture(define({ name: 'Gate', stages: { work: session([way('decide')]), decide: { does: { gate: true }, prompt: 'Ship it?', to: [way('ship', 'Approve shipping.'), way('work', 'Request changes.')] }, ship: { does: { command: 'true' }, to: [way('end')] } } }));
    expect(p.rows.map((r) => r.kind)).toEqual(['role', 'gate', 'command']);
    expect(p.edges.map((e) => e.kind)).toEqual(['forward', 'forward', 'return']);
    holdsToRows(p);
  });

  it('draws the pull request workflow as Design drew it: three ways out of the first gate, then a straight line', () => {
    const action = (a: string, to: string) => ({ does: { action: a }, to: [way(to)] });
    const p = workflowPicture(define({
      name: 'Pull request workflow',
      stages: {
        choose: { does: { gate: true }, prompt: 'Choose how to open the request.', to: [way('draft', 'Open a draft first.'), way('review', 'Review first.'), way('ready', 'Skip review.')] },
        draft: action('open-draft', 'review'),
        review: { does: { role: 'review' }, prompt: 'Review the proposed changes.', to: [way('ready')] },
        ready: action('mark-ready', 'ci'),
        ci: action('watch-ci', 'merge'),
        merge: action('merge-when-green', 'base'),
        base: action('watch-base-pipeline', 'done'),
        done: action('mark-complete', 'end'),
      },
    }));
    expect(p.rows.map((r) => r.id)).toEqual(['choose', 'draft', 'review', 'ready', 'ci', 'merge', 'base', 'done']);
    expect(p.edges.filter((e) => e.kind === 'branch')).toHaveLength(3);
    // As drawn: the gate and the line below it in one column, the draft furthest right, review between them, and the
    // way that skips review bending round to the left of them all.
    const x = Object.fromEntries(p.rows.map((r) => [r.id, r.x]));
    expect(['ready', 'ci', 'merge', 'base', 'done'].every((id) => x[id] === x.choose)).toBe(true);
    expect(x.draft).toBe(1);
    expect(x.review! > x.choose! && x.review! < x.draft!).toBe(true);
    const skip = p.edges.find((e) => e.from === 'choose' && e.to === 'ready')!;
    expect(Math.min(...skip.points.map((pt) => pt.x))).toBe(0);
    holdsToRows(p);
  });

  it('gives each of two stages that share a rank a row of its own', () => {
    const p = workflowPicture(define({ name: 'Diamond', stages: { a: session([way('b', 'one'), way('c', 'two')]), b: session([way('d')]), c: session([way('d')]), d: session([way('end')]) } }));
    expect(p.rows.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
    holdsToRows(p);
  });

  it('lays out forty stages', () => {
    const stages = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`s${i}`, session([way(i === 39 ? 'end' : `s${i + 1}`)])]));
    const p = workflowPicture(define({ name: 'Large', stages }));
    expect(p.rows).toHaveLength(40);
    expect(p.edges).toHaveLength(39);
    expect(p.edges.at(-1)!.points.at(-1)!.y).toBeGreaterThan(39);
    holdsToRows(p);
  });

  it('gives the same picture for the same definition', () => {
    const f = () => define({ name: 'Loop', stages: { build: session([way('review')]), review: session([way('end', 'ok'), way('build', 'fix')]) } });
    expect(workflowPicture(f())).toEqual(workflowPicture(f()));
  });
});
