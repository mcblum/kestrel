import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, workflowProblem, stageKind, type Workflow, type WorkflowKnown } from '@kestrel/agent-contract/shared/workflow';
import { newRun, stageOpening, workflowStep, type Run } from '@kestrel/agent-contract/shared/workflow-run';
import { NEST_ID } from '@kestrel/agent-contract/shared/factory-ids';
import { asElsewhereRecord, NO_ELSEWHERE, reportVerdict, withExpect, type ElsewhereRecord } from '@kestrel/agent-contract/shared/delegate-elsewhere';
import {
  carriedOf, carriedText, NEST_TAKES_NO_REQUESTS, originData, originOf, OWN_FACTORY_REFUSAL, requestOutcomeText, requestStand, stageRequestLine, toldOf, withTold,
  type RequestOrigin, type RunEnd,
} from '@kestrel/agent-contract/shared/factory-requests';

const factories = [{ id: 'f-infra', name: 'Infrastructure', projects: ['example.com/ops/config'] }];
const known: WorkflowKnown = { roles: BUILT_IN_ROLES, agents: [], factories, home: { id: 'f-products', name: 'Products' } };

const doc = (call: Record<string, unknown>, prompt: string | null = 'A DNS entry for the new service.'): Record<string, unknown> => ({
  name: 'Ship a service',
  start: 'build',
  stages: {
    build: { does: { role: 'Build' }, prompt: 'Build it.', to: [{ stage: 'dns' }] },
    dns: { does: call, ...(prompt === null ? {} : { prompt }), to: [{ stage: 'end', when: 'Done', on: 'pass' }, { stage: 'build', when: 'Could not', on: 'fail' }] },
  },
});

const define = (raw: Record<string, unknown>): Workflow => {
  const parsed = parseWorkflow(raw, known);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.workflow;
};

describe('a request stage in a definition', () => {
  it('reads a factory by name into its id, waiting by default, as a stage the runner carries out', () => {
    const def = define(doc({ factory: 'infrastructure', project: 'example.com/ops/config' }));
    expect(def.stages.dns!.does).toEqual({ factory: 'f-infra', project: 'example.com/ops/config', waits: true });
    expect(stageKind(def.stages.dns!.does)).toBe('request');
    expect(define(doc({ factory: 'f-infra', waits: false })).stages.dns!.does).toEqual({ factory: 'f-infra', waits: false });
  });

  it('refuses The Nest, its own factory, an unknown factory, a project not in it, a waits that is not true or false, and no prompt', () => {
    expect(workflowProblem(doc({ factory: NEST_ID }), known)).toContain(NEST_TAKES_NO_REQUESTS);
    expect(workflowProblem(doc({ factory: 'Products' }), known)).toContain(OWN_FACTORY_REFUSAL);
    expect(workflowProblem(doc({ factory: 'Billing' }), known)).toContain('Infrastructure');
    expect(workflowProblem(doc({ factory: 'Infrastructure', project: 'example.com/team/app' }), known)).toMatch(/example\.com\/team\/app/);
    expect(workflowProblem(doc({ factory: 'Infrastructure', waits: 'yes' }), known)).toMatch(/waits/);
    expect(workflowProblem(doc({ factory: 'Infrastructure' }, null), known)).not.toBeNull();
  });

  it('still parses a stored definition naming a factory since deleted', () => {
    const parsed = parseWorkflow(doc({ factory: 'f-gone' }), { roles: BUILT_IN_ROLES, agents: [], factories, lenient: true });
    expect(parsed.ok).toBe(true);
  });
});

describe('what came of a request: the one rule', () => {
  const ended = (id: string, state: RunEnd['state'] = 'ended'): RunEnd => ({ id, name: 'DNS entry', state, reason: state === 'stopped' ? 'The check failed.' : null, summary: 'Added the record.' });

  it('is declined when the foreman or the user declined, and failed when nothing could start', () => {
    expect(requestStand({ decision: 'declined', reason: 'Not ours.', runs: [] }, [])).toEqual({ outcome: { result: 'declined', summary: 'Not ours.', runs: [] } });
    expect(requestStand({ decision: 'failed', reason: 'No project.', runs: [] }, [])).toMatchObject({ outcome: { result: 'failed' } });
  });

  it('waits on the user when the foreman asks (or none can run), which is no end', () => {
    expect(requestStand({ decision: 'asked', reason: 'No foreman can run.', runs: [] }, [])).toEqual({ asked: 'No foreman can run.' });
    expect(requestStand({ decision: 'pending', reason: null, runs: [] }, [])).toBeNull();
  });

  it('is over only when every routed run is over: done when all ended, failed when any stopped', () => {
    const a = { decision: 'routed' as const, reason: null, runs: ['r1', 'r2'] };
    expect(requestStand(a, [ended('r1'), ended('r2', 'running')])).toBeNull();
    expect(requestStand(a, [ended('r1')])).toBeNull();
    const finished = requestStand(a, [ended('r1'), ended('r2')]);
    expect(finished).toMatchObject({ outcome: { result: 'done', runs: ['r1', 'r2'] } });
    expect(finished && 'outcome' in finished && finished.outcome.summary).not.toContain('(r1)');
    expect(requestStand(a, [ended('r1'), ended('r2', 'stopped')])).toMatchObject({ outcome: { result: 'failed' } });
  });

  it('words the outcome once, bounded', () => {
    expect(requestOutcomeText('Infrastructure', { result: 'declined', summary: 'Not ours.', runs: [] })).toBe('The factory "Infrastructure" declined your request. Not ours.');
    const long = requestStand({ decision: 'declined', reason: 'x'.repeat(5000), runs: [] }, []);
    expect(long && 'outcome' in long ? long.outcome.summary.length : 0).toBeLessThanOrEqual(1500);
  });
});

describe('where a request came from, kept with its arrival', () => {
  const origin: RequestOrigin = { run: 'run-1', workflowName: 'Ship a service', stage: 'dns', session: 'lead-1', machine: 'mac', waits: true, depth: 2 };

  it('reads back only from an arrival of another factory', () => {
    const data = originData(origin);
    expect(originOf({ source: { kind: 'factory', name: 'Products', input: null, label: '' }, data })).toEqual(origin);
    expect(originOf({ source: { kind: 'you', name: 'You', input: null, label: '' }, data })).toBeNull();
  });

  it('marks the sender told, so the outcome goes once', () => {
    const data = withTold(originData(origin), 'told');
    expect(toldOf({ data })).toEqual({ told: true, toldGen: 0, toldAsked: false });
    expect(data.told).toBe(true);
  });

  it('marks a later generation by its number, and reads an untold arrival as no generation', () => {
    const data = withTold(originData(origin), 'told', 2);
    expect(data.told).toBe(2);
    expect(toldOf({ data })).toEqual({ told: true, toldGen: 2, toldAsked: false });
    expect(toldOf({ data: originData(origin) })).toEqual({ told: false, toldGen: -1, toldAsked: false });
    expect(withTold(originData(origin), 'toldAsked', 3).toldAsked).toBe(true);
  });
});

describe('the outcome crossing between computers', () => {
  it('survives the trip as the text of a report, and anything else is refused', () => {
    const c = { arrival: 'a1', factoryName: 'Infrastructure', run: 'run-1', stage: null, outcome: { result: 'done' as const, summary: 'Added.', runs: ['r9'] } };
    expect(carriedOf(carriedText(c))).toEqual(c);
    expect(carriedOf('not json')).toBeNull();
    expect(carriedOf(JSON.stringify({ arrival: 'a1' }))).toBeNull();
  });

  it('is accepted only against the expectation made when sending: notes keep it, the outcome ends it, each report once', () => {
    const machine = { id: 'node-1', name: 'Worker' };
    const record: ElsewhereRecord = withExpect(NO_ELSEWHERE, { whoId: 'lead-1', targetId: 'a1', targetTitle: 'Infrastructure', machine, as: 'factory', at: 0 });
    const note = reportVerdict(record, 'node-1', { reportId: 'n1', fromId: 'a1', toId: 'lead-1', as: 'factory-note', text: '' });
    expect(note.deliver).toBe(true);
    const after = note.deliver ? note.record : record;
    expect(after.expects).toHaveLength(1);
    const final = reportVerdict(after, 'node-1', { reportId: 'o1', fromId: 'a1', toId: 'lead-1', as: 'factory', text: '' });
    expect(final.deliver).toBe(true);
    const done = final.deliver ? final.record : after;
    expect(done.expects).toHaveLength(0);
    expect(reportVerdict(done, 'node-1', { reportId: 'o1', fromId: 'a1', toId: 'lead-1', as: 'factory', text: '' })).toEqual({ deliver: false, already: true });
    // A later outcome of the same request (its run reopened by Retry stage) from the computer that took it still gets through,
    // and survives the record's round trip; whether it is new is the generation's to decide (requests.ts `accept`).
    expect(done.answeredFactory).toEqual([{ targetId: 'a1', whoId: 'lead-1', machineId: 'node-1' }]);
    const stored = asElsewhereRecord(JSON.parse(JSON.stringify(done)));
    expect(stored.answeredFactory).toEqual(done.answeredFactory);
    const again = reportVerdict(stored, 'node-1', { reportId: 'o2', fromId: 'a1', toId: 'lead-1', as: 'factory', text: '' });
    expect(again.deliver).toBe(true);
    // Never from another computer, about another arrival, or for another session.
    expect(reportVerdict(done, 'other', { reportId: 'o4', fromId: 'a1', toId: 'lead-1', as: 'factory', text: '' }).deliver).toBe(false);
    expect(reportVerdict(done, 'node-1', { reportId: 'o5', fromId: 'a2', toId: 'lead-1', as: 'factory', text: '' }).deliver).toBe(false);
    expect(reportVerdict(done, 'node-1', { reportId: 'o6', fromId: 'a1', toId: 'lead-2', as: 'factory', text: '' }).deliver).toBe(false);
    expect(reportVerdict(done, 'node-1', { reportId: 'o7', fromId: 'a1', toId: 'lead-1', as: 'asker', text: '' }).deliver).toBe(false);
    expect(reportVerdict(record, 'other', { reportId: 'o3', fromId: 'a1', toId: 'lead-1', as: 'factory', text: '' }).deliver).toBe(false);
  });
});

describe('a stage session that asked and waits', () => {
  const def = define({ name: 'Ship', start: 'build', stages: { build: { does: { role: 'Build' }, prompt: 'Build it.', timeoutMinutes: 30, to: [{ stage: 'end' }] } } });
  const running = (): Run => {
    let run = newRun({ id: 'run-1', workflow: { id: 'w1', version: 1, name: 'Ship' }, def, machine: 'm1', lead: 'lead', project: 'p1', input: { kind: 'session', text: 'Ship it.', session: 'lead' }, inFactory: { id: 'f-products', name: 'Products' } }, 0);
    run = workflowStep(run, { type: 'started' }, 0).run;
    return workflowStep(run, { type: 'session', stage: 'build', session: 's-build' }, 0).run;
  };

  it('waits with the session named, its time not counted, and takes up again when that session\'s next turn starts', () => {
    const waiting = workflowStep(running(), { type: 'awaiting', stage: 'build', line: 'Waiting for the factory "Infrastructure".', on: { arrival: 'a1' } }, 10 * 60_000).run;
    expect(waiting.state).toBe('waiting');
    expect(waiting.deadline).toBeNull();
    expect(waiting.wait).toMatchObject({ session: 's-build', on: { arrival: 'a1' }, left: 20 * 60_000 });
    expect(waiting.ask).toBeFalsy();
    const linked = workflowStep(waiting, { type: 'wait-on', stage: 'build', line: 'Waiting for its run r9.', on: { run: 'r9' } }, 11 * 60_000).run;
    expect(linked.wait?.on).toEqual({ arrival: 'a1', run: 'r9' });
    const back = workflowStep(linked, { type: 'replied', stage: 'build' }, 60 * 60_000).run;
    expect(back.state).toBe('running');
    expect(back.deadline).toBe(60 * 60_000 + 20 * 60_000);
  });

  it('tells a stage of a factory run, and only of one, that it may ask another factory', () => {
    expect(stageOpening(running(), 'build')).toContain(stageRequestLine('factory_request'));
    expect(stageOpening({ ...running(), inFactory: null }, 'build')).not.toContain(stageRequestLine('factory_request'));
    expect(stageOpening({ ...running(), inFactory: { id: NEST_ID, name: 'The Nest' } }, 'build')).not.toContain(stageRequestLine('factory_request'));
  });
});
