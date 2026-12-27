import { describe, expect, it } from 'vitest';
import type { Followup, FollowupPlan, PlanBox, PlanCombine, PlanWork, SessionView } from '@kestrel/agent-contract/core';
import { asHeadRecord } from '@kestrel/agent-contract/computers';
import { needsOf, planSessionOf, type RunNeeds } from './followup-plan-needs.ts';
import { RUN_CHANGE_KIND } from './followup-run-changes.ts';
import { EMPTY_PLAN } from '@kestrel/agent-contract/core';

const NOW = new Date(2027, 0, 5, 12).getTime();
const REPLY = { id: 'm9', text: 'The export is ready. Which bucket should it go to?' };
const list = (checked: string[] = [], more: Partial<Followup> = {}): Followup => ({ title: 'Launch', items: ['a', 'b', 'c'].map((key) => ({ key, text: `Do ${key}`, checked: checked.includes(key) })), ...more });
const box = (id: string, track: string, at: number, more: Partial<PlanBox> = {}): PlanBox => ({ id, track, at, name: `Work ${id}`, by: 'session', project: 'p1', ...more });
const work = (id: string, items: string[], more: Partial<PlanWork> = {}): PlanWork => ({ id, kind: 'session', items, at: NOW - 600_000, state: 'started', ...more });
/** Two tracks: step A (item a) then step B (item b), and step C (item c). */
const plan = (tries: Record<string, PlanWork[]> = {}, boxes: Record<string, Partial<PlanBox>> = {}): FollowupPlan => ({
  ...EMPTY_PLAN, state: 'ready', tracks: { t1: 0, t2: 1 },
  boxes: { A: box('A', 't1', 0, boxes.A), B: box('B', 't1', 1, boxes.B), C: box('C', 't2', 0, boxes.C) },
  places: { a: { box: 'A', at: 0 }, b: { box: 'B', at: 0 }, c: { box: 'C', at: 0 } }, picks: { a: 'go', b: 'go', c: 'go' }, work: tries,
});
type Row = Partial<SessionView> & { archived?: true };
const session = (id: string, { archived: _archived, ...more }: Row = {}): SessionView => ({ id, title: id, agent: 'claude', state: 'done', note: '', startedIn: 'p1', landedIn: null, filing: { projectId: 'p1', status: 'started' }, request: null, tags: [], ...more } as unknown as SessionView);
const ask = (p: FollowupPlan, l: Followup, rows: Record<string, Row> = {}): RunNeeds =>
  needsOf(p, l, { now: NOW, sessionOf: (id) => (rows[id] ? planSessionOf(session(id, rows[id]), rows[id]!.archived === true) : null) });
const flow = (more: object): SessionView['prWorkflows'] => [{ id: 'w1', choices: { order: 'ready-now' }, index: 0, status: 'working', line: 'Opening it', title: 'Add the export', ...more }] as unknown as SessionView['prWorkflows'];

describe('what a run needs from the user', () => {
  it('has an entry for every step and track, and asks nothing while all is under way', () => {
    const out = ask(plan({ A: [work('s1', ['a'])] }), list(), { s1: { state: 'running' } });
    expect(out).toEqual({ needs: [], run: [], tracks: { t1: [], t2: [] }, steps: { A: { needs: [], reply: null }, B: { needs: [], reply: null }, C: { needs: [], reply: null } }, requests: [], work: [], items: {
      a: { result: null, session: 's1', branch: null, combine: null, request: null }, b: { result: null, session: null, branch: null, combine: null, request: null }, c: { result: null, session: null, branch: null, combine: null, request: null },
    } });
  });

  it('shows what a worker wrote when its turn ended with items open, and judges nothing in it', () => {
    const out = ask(plan({ A: [work('s1', ['a'])] }), list(), { s1: { lastReply: REPLY } });
    expect(out.needs).toEqual([{ kind: 'open', track: 't1', step: 'A', items: ['a'], session: 's1', reply: REPLY }]);
    expect(out.tracks.t1).toEqual(out.needs);
    expect(out.steps.A).toEqual({ needs: out.needs, reply: { session: 's1', said: REPLY } });
  });

  it('keeps the words of a finished step to be read, without calling them a question', () => {
    const out = ask(plan({ A: [work('s1', ['a'])] }), list(['a']), { s1: { lastReply: REPLY } });
    expect(out.needs).toEqual([]);
    expect(out.steps.A!.reply).toEqual({ session: 's1', said: REPLY });
  });

  it('shows an open question or card, also after its items were checked', () => {
    const asking: Row = { state: 'attention', note: 'Needs you', pendingInputIds: ['q1'] };
    const open = ask(plan({ A: [work('s1', ['a'])] }), list(), { s1: asking });
    expect(open.needs).toMatchObject([{ kind: 'asks', ask: { type: 'input', id: 'q1' }, done: false, session: 's1' }]);
    const done = ask(plan({ A: [work('s1', ['a'])] }), list(['a']), { s1: asking });
    expect(done.needs).toMatchObject([{ kind: 'asks', ask: { type: 'input', id: 'q1' }, done: true, step: 'A', items: ['a'] }]);
    const next = ask(plan({ A: [work('s1', ['a'])] }), list(['a']), { s1: { openCards: { next: 'n1' }, lastReply: REPLY } });
    expect(next.needs).toMatchObject([{ kind: 'asks', ask: { type: 'next', messageId: 'n1' }, done: true, reply: REPLY }]);
  });

  describe('a change its orchestrator proposed', () => {
    const lead = list([], { runSessionId: 'lead' });
    const card = (id = 'c1') => ({ openCards: { suggestions: [{ id: 'tag', kind: 'tag' }, { id, kind: RUN_CHANGE_KIND }] } });
    const proposed = (session: string, track: string | null, id = 'c1') => ({ kind: 'asks', ask: { type: 'card', id, card: RUN_CHANGE_KIND }, done: false, track, step: null, items: [], session, reply: null });

    it('is one need of the run while its card is open, and none once it is accepted, cancelled or withdrawn', () => {
      const out = ask(plan(), lead, { lead: card() });
      expect(out.needs).toEqual([proposed('lead', null)]);
      expect(out.run).toEqual(out.needs);
      expect(ask(plan(), lead, { lead: { openCards: { suggestions: [{ id: 'tag', kind: 'tag' }] } } }).needs).toEqual([]);
      expect(ask(plan(), lead, { lead: {} }).needs).toEqual([]);
      // Archived, its card is gone; what is left to say is that the run stands still.
      expect(ask(plan(), lead, { lead: { ...card(), archived: true } }).needs).toMatchObject([{ kind: 'stopped', session: 'lead' }]);
    });

    it('is not counted again as its session waiting, nor in place of a question it asks too', () => {
      expect(ask(plan(), lead, { lead: { ...card(), state: 'attention', note: 'Needs you' } }).needs).toEqual([proposed('lead', null)]);
      expect(ask(plan(), lead, { lead: { ...card(), state: 'attention', note: 'Needs you', pendingInputIds: ['q1'] } }).needs).toMatchObject([{ ask: { type: 'input', id: 'q1' } }, { ask: { type: 'card', id: 'c1' } }]);
      expect(ask(plan(), lead, { lead: { openCards: { suggestions: ['c1', 'c2'].map((id) => ({ id, kind: RUN_CHANGE_KIND })) } } }).needs).toEqual([proposed('lead', null), proposed('lead', null, 'c2')]);
    });

    it('belongs to the track whose own orchestrator proposed it', () => {
      const out = ask({ ...plan(), orchestrators: { t2: { id: 'o2', at: NOW, state: 'started' } } }, lead, { lead: {}, o2: card() });
      expect(out.tracks.t2).toEqual([proposed('o2', 't2')]);
      expect(out.needs).toEqual(out.tracks.t2);
      expect(out.run).toEqual([]);
    });

    it('is known of an orchestrator on another computer, from the head its computer sends', () => {
      const head = asHeadRecord({ kind: 'head', machine: { id: 'worker' }, session: { id: 'lead', title: 'lead', agent: 'codex', createdAt: 1, updatedAt: 2, state: 'done', ...card() } })!.head;
      expect(ask(plan(), lead, { lead: JSON.parse(JSON.stringify(head)) as Row }).needs).toEqual([proposed('lead', null)]);
    });
  });

  it('says a step that stopped and why, and still what it asked', () => {
    const p = plan({ A: [work('s1', ['a'])], C: [work('s2', ['c'], { state: 'refused', why: 'The branch is gone.' })] });
    const out = ask(p, list(), { s1: { state: 'attention', note: 'Failed · it broke', openCards: { next: 'n1' } } });
    expect(out.tracks.t1!.map((n) => n.kind)).toEqual(['stopped', 'asks']);
    expect(out.tracks.t2).toMatchObject([{ kind: 'stopped', why: 'The branch is gone.', items: ['c'] }]);
    expect(ask(p, list()).tracks.t1).toMatchObject([{ kind: 'stopped', why: 'Its session is no longer here.' }]);
  });

  it('says the user’s own work only once it is confirmed and nothing is before it', () => {
    const p = plan({}, { B: { by: 'you' }, C: { by: 'you' } });
    expect(ask(p, list()).needs).toEqual([{ kind: 'yours', track: 't2', step: 'C', items: ['c'], session: null }]);
    expect(ask(p, list(['a', 'c'])).needs).toMatchObject([{ kind: 'yours', step: 'B' }]);
    expect(ask({ ...p, picks: { ...p.picks, c: 'on' } }, list()).needs).toEqual([]);
  });

  it('says what a factory asks, with its arrival, also once the item is checked', () => {
    const p = plan({ A: [work('r1', ['a'], { kind: 'request', asked: 'Which region?', arrival: 'x1' })] }, { A: { by: 'factory', factory: 'f1' } });
    for (const checked of [[], ['a']]) expect(ask(p, list(checked)).needs).toMatchObject([{ kind: 'factory', asks: 'Which region?', arrival: 'x1', session: null }]);
  });

  it('keeps a waiting workflow card of a finished step, by its track and project', () => {
    const p = plan({ A: [work('s1', ['a'])] });
    const out = ask(p, list(['a']), { s1: { prWorkflows: flow({ awaitingStart: true }) } });
    expect(out.needs).toMatchObject([{ kind: 'request', step: 'A', session: 's1', request: { stage: 'start', workflow: 'w1', project: 'p1', scope: { kind: 'track', track: 't1' }, title: 'Add the export' } }]);
    expect(out.requests).toHaveLength(1);
  });

  it('says a pull request’s own state, and asks only for the ones that need something', () => {
    const p = plan({ A: [work('s1', ['a'])] });
    const requestRef = { host: 'gitlab' as const, number: 7, url: 'https://git.example.test/7' };
    const stage = (row: Row) => { const out = ask(p, list(['a']), { s1: row }); return [out.requests[0]?.stage, out.requests.length, out.needs.length]; };
    expect(stage({ request: 'open', requestRef })).toEqual(['open', 1, 1]);
    expect(stage({ request: 'draft', requestRef })).toEqual(['draft', 1, 0]);
    expect(stage({ request: 'merged', requestRef })).toEqual(['merged', 1, 0]);
    expect(stage({ request: 'open', requestRef, prWorkflows: flow({ number: 7 }) })).toEqual(['working', 1, 0]);
    expect(stage({ request: 'closed', requestRef, prWorkflows: flow({ number: 7, status: 'failed' }) })).toEqual(['closed', 1, 0]);
    expect(stage({ request: 'open', requestRef, prWorkflows: flow({ number: 7, status: 'failed', line: 'A check failed.' }) })).toEqual(['failed', 1, 1]);
    expect(stage({ request: 'open', requestRef, prWorkflows: flow({ number: 7, status: 'needs your input' }) })).toEqual(['input', 1, 1]);
    // An older request's workflow says nothing of the newest one, nor the newest of it.
    expect(ask(p, list(['a']), { s1: { request: 'open', requestRef, prWorkflows: flow({ number: 5, mergedAt: 4 }) } }).requests.map((r) => [r.number, r.stage, r.url])).toEqual([[5, 'merged', null], [7, 'open', requestRef.url]]);
  });

  it('puts what the run’s own session holds on the run', () => {
    const out = ask(plan(), list([], { runSessionId: 'lead' }), { lead: { prWorkflows: flow({ awaitingStart: true }), pendingInputIds: ['q'], state: 'attention', note: 'Needs you' } });
    expect(out.run.map((n) => [n.kind, n.track, n.session])).toEqual([['asks', null, 'lead'], ['request', null, 'lead']]);
    expect(out.requests).toMatchObject([{ scope: { kind: 'run' }, project: 'p1' }]);
  });

  it('puts a try on what it still holds: one the user retried is gone, a later one takes the items', () => {
    const over = ask(plan({ A: [work('s1', ['a'], { over: true }), work('s2', ['a'])] }), list(), { s1: { lastReply: REPLY, pendingInputIds: ['q'] }, s2: { state: 'running' } });
    expect(over.needs).toEqual([]);
  });

  it('says once, with all its items, what a session the user gave items to needs', () => {
    const own = list();
    const given: Followup = { ...own, items: own.items.map((i) => (i.key === 'c' ? i : { ...i, launchedSessionId: 'mine' })) };
    const loose = { ...plan(), places: { c: { box: 'C', at: 0 } } };
    expect(ask(loose, given, { mine: { lastReply: REPLY } }).run).toEqual([{ kind: 'open', track: null, step: null, items: ['a', 'b'], session: 'mine', reply: REPLY }]);
    expect(ask(plan(), given, { mine: {} }).needs).toMatchObject([{ step: 'A', items: ['a'] }, { step: 'B', items: ['b'] }]);
  });

  it('reads a session on another computer from its head, and one of an older Kestrel without its words', () => {
    const p = plan({ A: [work('s1', ['a'])], C: [work('s2', ['c'])] });
    const headOf = (id: string, more: object) => JSON.parse(JSON.stringify(asHeadRecord({ kind: 'head', machine: { id: 'worker' }, session: { id, title: id, agent: 'codex', createdAt: 1, updatedAt: 2, ...more } })!.head)) as Row;
    const out = ask(p, list(), { s1: headOf('s1', { state: 'done', lastReply: REPLY }), s2: headOf('s2', { state: 'attention', note: 'Needs you' }) });
    expect(out.needs).toMatchObject([{ kind: 'open', session: 's1', reply: REPLY }, { kind: 'asks', session: 's2', ask: { type: 'waiting' }, reply: null }]);
  });

  it('asks nothing for one put away, and keeps its pull request', () => {
    const out = ask(plan({ A: [work('s1', ['a'])] }), list(['a']), { s1: { archived: true, pendingInputIds: ['q'], request: 'merged' } });
    expect([out.needs, out.requests.map((r) => r.stage)]).toEqual([[], ['merged']]);
  });
});

describe('where the finished work is', () => {
  const tries = { A: [work('s1', ['a'])], B: [work('s2', ['b'])], C: [work('s3', ['c'])] };
  const together = (more: Partial<PlanCombine> = {}): PlanCombine => ({ id: 'c1', project: 'p1', track: null, by: 'orchestrator', at: NOW - 600_000, state: 'offered', parts: [{ session: 's1', items: ['a'], branch: 'x/a', sha: 'abc', did: ['Add A'] }], left: [], ...more });
  const with_ = (more: Partial<PlanCombine>): FollowupPlan => ({ ...plan(tries), combines: { c1: together(more) } });
  const rows = { s1: { branch: 'x/a' }, s2: {}, s3: {} };

  it('says what is finished and in no pull request, and whether the rest is done too', () => {
    expect(ask(plan(tries), list(['a', 'b']), { ...rows, s3: { state: 'running' } }).work).toMatchObject([{ project: 'p1', track: null, stage: 'loose', items: ['a', 'b'], sessions: ['s1', 's2'], complete: false, by: null }]);
    expect(ask(plan(tries), list(['a', 'b', 'c']), rows).work).toMatchObject([{ stage: 'loose', complete: true }]);
  });

  it('says what was brought together, by whom, and that later work is in none', () => {
    const out = ask(with_({ opened: true }), list(['a', 'b']), { ...rows, s3: { state: 'running' }, c1: { prWorkflows: flow({ number: 7, status: 'done', terminal: true }), request: 'open' } });
    expect(out.work).toMatchObject([{ combine: 'c1', items: ['a'], by: 'orchestrator', opened: true, request: { number: 7 } }, { stage: 'loose', items: ['b'], complete: false }]);
    expect(out.items.a).toMatchObject({ result: 'Add A', session: 's1', branch: 'x/a', combine: 'c1', request: { number: 7 } });
    expect(out.items.b).toMatchObject({ session: 's2', combine: null, request: null });
  });

  it('puts its card and its trouble among what the run needs, and with the track it is for', () => {
    const card = ask(with_({}), list(['a']), { ...rows, c1: { prWorkflows: flow({ awaitingStart: true }) } });
    expect(card.run).toMatchObject([{ kind: 'request', session: 'c1', items: ['a'], request: { stage: 'start', scope: { kind: 'run' } } }]);
    const blocked = ask(with_({ track: 't1', state: 'blocked', parts: [], blocked: [{ session: 's1', items: ['a'], why: 'Asleep' }] }), list(['a']), { ...rows, s2: { state: 'running' } });
    expect(blocked.tracks.t1).toMatchObject([{ kind: 'combine', stand: 'blocked', session: null, items: ['a'], blocked: [{ why: 'Asleep' }] }]);
    expect(blocked.run).toEqual([]);
    expect(blocked.needs.filter((n) => n.kind === 'combine')).toHaveLength(1);
    expect(blocked.work).toMatchObject([{ stage: 'blocked' }, { stage: 'loose', items: ['a'] }]);
  });

  it('does not count work that changed nothing as waiting for a pull request', () => {
    const out = ask(with_({ state: 'nothing', parts: [], left: [{ session: 's1', items: ['a'], why: 'it changed no files', settled: true }] }), list(['a']), { ...rows, s2: { state: 'running' }, s3: { state: 'running' } });
    expect(out.work).toEqual([]);
    expect(out.needs).toEqual([]);
  });

  it('prefers what the session said it did, until its check is undone', () => {
    const said = (undone?: true) => ({ ...list(['a']), items: list(['a']).items.map((i) => (i.key === 'a' ? { ...i, agentCompletion: { token: 't', title: 'W', result: 'Moved it.', ...(undone ? { undone } : {}) } } : i)) });
    const open = { ...rows, c1: { prWorkflows: flow({ awaitingStart: true }) } };
    expect(ask(with_({}), said(), open).items.a!.result).toBe('Moved it.');
    expect(ask(with_({}), said(true), open).items.a!.result).toBe('Add A');
  });
});
