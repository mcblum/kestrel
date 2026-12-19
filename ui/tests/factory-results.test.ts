// The Results tabs (design/factory-results): a workflow's busy, few-runs and empty states, an agent's, and the period's
// persistence per page. The server's answers are worked out by the shared module over hand-built runs and parts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act } from 'react';
import { agentResults, DAY_MS, workflowResults } from '@kestrel/server/factory-results';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import type { AgentPart } from '@kestrel/server/agent-parts';
import { withDesktopDOM } from './desktop-dom.ts';

const MIN = 60_000;
const UNTIL = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1).getTime();
const STAGES = [{ id: 'design', name: 'Design' }, { id: 'build', name: 'Build' }];
let n = 0;
const run = (as: 'done' | 'failed', o: { ago?: number; retries?: number } = {}): Run => ({
  id: `r${++n}`, workflow: { id: 'w1', version: 1, name: 'Ship' }, def: { stages: { design: { name: 'Design' }, build: { name: 'Build' } } },
  state: as === 'done' ? 'ended' : 'stopped', at: as === 'done' ? null : 'build', history: [], tallied: true,
  stages: { design: { session: null, runs: 1, tries: 1, report: null, tally: { workMs: 5 * MIN, waitMs: MIN, retries: 0, asked: 1, sentBack: 0, claimsTried: 2, claimsFailed: as === 'failed' ? 1 : 0 } },
    build: { session: null, runs: 1, tries: 1, report: null, tally: { workMs: 20 * MIN, waitMs: 0, retries: o.retries ?? 1, asked: 0, sentBack: 0, claimsTried: 0, claimsFailed: 0 } } },
  startedAt: UNTIL - (o.ago ?? 1) * DAY_MS - 30 * MIN, updatedAt: UNTIL - (o.ago ?? 1) * DAY_MS, endedAt: UNTIL - (o.ago ?? 1) * DAY_MS, endedAs: as, activeMs: 25 * MIN,
} as unknown as Run);

const busy = [...Array.from({ length: 9 }, () => run('done')), run('failed', { retries: 3 }), ...Array.from({ length: 8 }, () => run('done', { ago: 40 })), ...Array.from({ length: 2 }, () => run('failed', { ago: 40 }))];
const part = (agent: string, sentBack = 0): AgentPart => ({ session: `s${++n}`, machine: 'm', agent, version: 1, project: null, at: UNTIL - DAY_MS, doneAt: UNTIL - DAY_MS, done: true, sentBack, findings: 0, rounds: 0, fallback: 0, tokens: 0, claimsTried: 0, claimsFailed: 0 });
const agents = [{ id: 'a1', def: { name: 'Kestrel Design', role: 'design', factory: 'f1', scope: 'all' } }, { id: 'a2', def: { name: 'Mobile Design', role: 'design', factory: 'f1', scope: 'all' } }];
const parts = [...Array.from({ length: 12 }, (_, i) => part('a1', i < 3 ? 1 : 0)), part('a2', 1)];

function answer(path: string, workflowRuns: readonly Run[]): unknown {
  const url = new URL(path, 'http://x');
  const days = Number(url.searchParams.get('days'));
  const until = Number(url.searchParams.get('until'));
  if (url.pathname.startsWith('/api/agents/')) return agentResults({ agent: agents[0]!, agents, factories: [{ id: 'f1', projects: [] }], parts, roleName: 'Design', days, until });
  return workflowResults({ workflowId: 'w1', stages: STAGES, runs: workflowRuns, days, until });
}

async function withResults(workflowRuns: readonly Run[], work: (load: (path: string) => Promise<any>, root: import('react-dom/client').Root, asked: string[]) => Promise<void>) {
  const asked: string[] = [];
  // The store's push channel is not under test: a socket that never opens.
  class QuietSocket { onopen = null; onmessage = null; onclose = null; onerror = null; close() {} send() {} addEventListener() {} removeEventListener() {} }
  Object.assign(globalThis, {
    WebSocket: QuietSocket,
    fetch: async (url: string) => {
      const path = url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '');
      asked.push(path);
      return new Response(JSON.stringify(answer(path, workflowRuns)), { status: 200 });
    },
  });
  await withDesktopDOM(async (vite, root) => {
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    await work((path) => vite.ssrLoadModule(path), root, asked);
  });
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

test("a workflow's Results: headline, period table, Stages with the highest value bold, Verification", async () => {
  await withResults(busy, async (load, root) => {
    const { createElement } = await import('react');
    const { WorkflowResultsTab } = await load('/src/factories/ResultsTab.tsx');
    await act(async () => root.render(createElement(WorkflowResultsTab, { workflowId: 'w1' })));
    await settle();
    const text = document.querySelector('.results')!.textContent!;
    assert.match(text, /90% done · up 10 percentage points/);
    assert.match(text, /Runs ending in each period, across all versions\. Times are medians per run\./);
    assert.match(text, /Bold marks the highest value in each column after Runs\./);
    assert.match(text, /“Asked you” counts gates, questions and cards that needed your answer\. “Sent back” counts requests for changes\./);
    assert.match(text, /1 of 20 claims failed · 19 worked\. Claims the agent couldn’t try are excluded\./);
    const bold = [...document.querySelectorAll('table[aria-label="Stages"] strong')].map((b) => b.textContent);
    // Design: waiting and asked; Build: retries, failures and working.
    assert.deepEqual(bold, ['1m', '10', '12', '1', '20m']);
    assert.equal(document.querySelectorAll('input[type=checkbox]').length, 0);
  });
});

test('few runs: the counts, a row per run, and no bold', async () => {
  await withResults([run('done'), run('failed')], async (load, root) => {
    const { createElement } = await import('react');
    const { WorkflowResultsTab } = await load('/src/factories/ResultsTab.tsx');
    await act(async () => root.render(createElement(WorkflowResultsTab, { workflowId: 'w1' })));
    await settle();
    const text = document.querySelector('.results')!.textContent!;
    assert.match(text, /1 done · 1 failed/);
    assert.match(text, /Too few runs ended in this period to compare completion rates\./);
    assert.equal(document.querySelectorAll('table[aria-label="Runs"] tbody tr').length, 2);
    assert.equal(document.querySelectorAll('table[aria-label="Stages"] strong').length, 0);
    assert.doesNotMatch(text, /Verification/);
  });
});

test('the period is remembered per page, and an empty period says so', async () => {
  await withResults([run('done', { ago: 20 })], async (load, root, asked) => {
    const { createElement } = await import('react');
    const { WorkflowResultsTab } = await load('/src/factories/ResultsTab.tsx');
    await act(async () => root.render(createElement(WorkflowResultsTab, { workflowId: 'w1' })));
    await settle();
    assert.match(asked.at(-1)!, /days=28/);
    const select = document.querySelector('select[aria-label="Period"]') as HTMLSelectElement;
    await act(async () => {
      for (const option of select.querySelectorAll('option')) option.toggleAttribute('selected', option.getAttribute('value') === '7');
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await settle();
    assert.match(asked.at(-1)!, /days=7/);
    assert.match(document.querySelector('.results')!.textContent!, /No runs ended during this period\. Choose the last 28 days to see earlier runs\./);
    // Left and come back: the choice holds for this workflow, and another workflow keeps the default.
    await act(async () => root.render(createElement('div')));
    await act(async () => root.render(createElement(WorkflowResultsTab, { workflowId: 'w1' })));
    assert.equal((document.querySelector('select[aria-label="Period"]') as HTMLSelectElement).value, '7');
    await act(async () => root.render(createElement(WorkflowResultsTab, { workflowId: 'w2', key: 'w2' })));
    assert.equal((document.querySelector('select[aria-label="Period"]') as HTMLSelectElement).value, '28');
  });
});

test("an agent's Results: headline, its periods and the agents of its role, with too few parts said", async () => {
  await withResults([], async (load, root) => {
    const { createElement } = await import('react');
    const { AgentResultsTab } = await load('/src/factories/ResultsTab.tsx');
    await act(async () => root.render(createElement(AgentResultsTab, { agentId: 'a1' })));
    await settle();
    const text = document.querySelector('.results')!.textContent!;
    assert.match(text, /3 of 12 parts sent back/);
    assert.match(text, /Completed parts across all versions\. A part counts once even if it came back more than once\./);
    assert.match(text, /Design agents in this factory/);
    assert.match(text, /25%/);
    assert.match(text, /Too few parts/);
    assert.match(text, /Shares appear after 10 completed parts\./);
    assert.equal(document.querySelector('table[aria-label="Agents"] strong')?.textContent, 'Kestrel Design');
  });
});
