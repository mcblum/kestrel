// The workflow tools (workflows/tools.ts): what an agent reads, what it proposes and the card that saves it, and starting
// a run only on the caller's yes.
import { beforeEach, describe, expect, it } from 'vitest';
import { Background } from '../background/registry.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/core';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { ToolResult } from '@kestrel/agent-contract';
import { WorkflowsBook } from './book.ts';
import { WorkflowRunner } from './runner.ts';
import { WorkflowsService } from './service.ts';
import { FakeHost } from './test-host.ts';
import { newRun, stepUnderWay, workflowStep } from '@kestrel/agent-contract/workflows';
import { workflowProposalKind, workflowReadText, workflowTools, type WorkflowProposal, type WorkflowTools } from './tools.ts';
import { Runs } from './runs.ts';

const known = async () => ({ roles: [...BUILT_IN_ROLES], agents: [] });
const definition = (prompt = 'Fix the bug.') =>
  JSON.stringify({ name: 'Fix it', start: 'build', stages: { build: { does: { role: 'build' }, prompt, to: [{ stage: 'end' }] } } });

describe('the workflow tools', () => {
  let service: WorkflowsService;
  let runner: WorkflowRunner;
  let suggested: Record<string, unknown>[];
  let yes: boolean;
  let tools: WorkflowTools;

  beforeEach(() => {
    const db = memoryPersistence();
    const host = new FakeHost();
    service = new WorkflowsService(new WorkflowsBook(db, () => host.t), new Runs(db), known);
    runner = new WorkflowRunner(service, host, new Background(), () => 'w1');
    suggested = [];
    yes = true;
    tools = workflowTools('lead', {
      service,
      runner,
      suggest: async (_id, args): Promise<ToolResult> => (suggested.push(args), { text: SHOWN_TEXT }),
      approve: async () => yes,
    });
  });

  it('lists none, then the saved one, and reads it with its definition', async () => {
    const first = (await tools.workflowList()).text;
    expect(first).toContain('no workflows of its own yet');
    expect(first).toContain('Pull request workflow (id pull-request): built into Kestrel');
    await service.save(null, definition());
    expect((await tools.workflowList()).text).toContain('Fix it (id ');
    const read = await tools.workflowRead({ workflow: 'fix it' });
    expect(read.text).toContain('build (role build)');
    expect(read.text).toContain('"start": "build"');
    expect((await tools.workflowRead({ workflow: 'nope' })).isError).toBe(true);
  });

  it('refuses a definition that does not parse before any card, naming the place', async () => {
    const bad = await tools.workflowPropose({ definition: JSON.stringify({ name: 'X', start: 'a', stages: { a: { does: { role: 'build' }, to: [{ stage: 'b' }] } } }) });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('stages.a');
    expect(suggested).toEqual([]);
  });

  it('proposes a new workflow, and a new version with what changed; the card saves it', async () => {
    const made = await tools.workflowPropose({ definition: definition(), why: 'For bugs.' });
    expect(made.text).toContain('Proposed the workflow Fix it');
    const proposal = suggested[0]!.proposal as WorkflowProposal;
    expect(proposal).toMatchObject({ workflowId: null, version: 1, why: 'For bugs.' });
    const kind = workflowProposalKind({ save: (id, raw) => service.save(id, raw) });
    const shown = await kind.propose({} as never, suggested[0]!);
    expect(shown.type === 'show' && shown.draft.buttons?.map((b) => b.label)).toEqual(['Not now', 'Save as version 1']);
    await kind.press({} as never, { payload: { proposal } } as unknown as Suggestion, 'save');
    expect((await service.view()).workflows.filter((f) => !f.builtIn)).toHaveLength(1);

    expect((await tools.workflowPropose({ workflow: 'Fix it', definition: definition() })).text).toContain('nothing changed');
    await tools.workflowPropose({ workflow: 'Fix it', definition: definition('Fix it properly.') });
    expect(suggested[1]).toMatchObject({ proposal: { version: 2, base: 1 } });
    expect(String(suggested[1]!.diff)).toContain('Fix it properly.');
  });

  it('gives a message field room when its author set no size, and says a refused start can be corrected', async () => {
    const text = JSON.stringify({
      name: 'Tell the team', start: 'post', options: [{ id: 'changes', label: 'Changes', kind: 'text', required: true }],
      stages: { post: { does: { action: 'notify', channel: 'Kestrel' }, prompt: '{{changes}}', to: [{ stage: 'end' }] } },
    });
    await tools.workflowPropose({ definition: text });
    const proposal = suggested[0]!.proposal as WorkflowProposal;
    expect(JSON.parse(proposal.text).options[0]).toMatchObject({ multiline: true, max: 2000 });
    await service.save(null, proposal.text);
    const refused = await tools.workflowStart({ workflow: 'Tell the team', options: { changes: 'x'.repeat(2001) } });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain('No run was started and nothing was sent: correct it');
    expect((await tools.workflowStart({ workflow: 'Tell the team', options: { changes: `One 1 → 2\n${'x'.repeat(300)}` } })).text).toContain('Started run');
  });

  it('refuses a proposal over the size limit before any card, though it is valid JSON', async () => {
    const big = await tools.workflowPropose({ definition: definition() + ' '.repeat(200_000) });
    expect(big).toMatchObject({ isError: true });
    expect(big.text).toContain('at most 200000 characters');
    expect(suggested).toEqual([]);
  });

  it('shows what a stage hands over, env and a conditioned failure way in full, in a text that can be proposed back as it was read', async () => {
    const stages = {
      check: { does: { role: 'build' }, prompt: 'Check it.', outputs: [{ id: 'version', label: 'Version', kind: 'text' }], to: [{ stage: 'ship' }] },
      ship: {
        does: { command: './release "$VERSION"' }, env: { VERSION: '{{check.version}}' },
        to: [{ stage: 'end', on: 'pass', when: 'Shipped' }, { stage: 'check', on: 'fail', when: 'Look again', if: { field: 'check.version', answered: true } }, { stage: 'tell', on: 'fail', when: 'Say so' }],
      },
      tell: { does: { role: 'build' }, prompt: 'Tell them.', to: [{ stage: 'end' }] },
    };
    await service.save(null, { name: 'Release the app', start: 'check', stages });
    const read = (await tools.workflowRead({ workflow: 'Release the app' })).text;
    const text = read.slice(read.indexOf('\n{'), read.lastIndexOf('\n}') + 2);
    expect(JSON.parse(text)).toMatchObject({ start: { stage: 'check', format: 2 }, stages: { check: { outputs: stages.check.outputs }, ship: { env: stages.ship.env, to: stages.ship.to } } });
    expect((await tools.workflowPropose({ workflow: 'Release the app', definition: text })).text).toContain('nothing changed');
    const plain = JSON.stringify({ ...JSON.parse(text), start: 'check' });
    expect((await tools.workflowPropose({ workflow: 'Release the app', definition: plain })).text).toContain('nothing changed');
  });

  it('names the steps after a stage in what an agent reads and on the card, and a run\'s failed step', async () => {
    const after = [{ action: 'notify', channel: 'Kestrel', text: 'The release failed: {{this.error}}', on: 'fail' }, { action: 'notify', channel: 'Kestrel', text: 'Over.', name: 'Say it is over', on: 'always', retries: 0 }];
    const text = JSON.stringify({ name: 'Release the app', stages: { ship: { name: 'Ship it', does: { command: './release' }, retries: 0, after, to: [{ stage: 'end' }] } } });
    await tools.workflowPropose({ definition: text });
    const shown = await workflowProposalKind({ save: (id, raw) => service.save(id, raw) }).propose({} as never, suggested[0]!);
    expect(shown.type === 'show' && shown.draft.reason).toContain('Steps: Notify Kestrel after Ship it (on failure), Say it is over after Ship it (always).');
    const saved = await service.save(null, text);
    const read = await tools.workflowRead({ workflow: 'Release the app' });
    expect(read.text).toContain('Steps after its stages:\n- after ship: Notify Kestrel · On failure\n- after ship: Say it is over · Kestrel · Always');
    const def = await service.named('Release the app');
    let run = workflowStep(newRun({ id: 'r1', workflow: { id: saved.id, version: 1, name: def.def.name }, def: def.def, machine: 'm', lead: 'lead', project: null, input: { kind: 'session', text: '', session: 'lead' } }, 0), { type: 'started' }, 1).run;
    run = workflowStep(run, { type: 'stop', reason: 'Stopped by you.' }, 2).run;
    expect(workflowReadText(def, [run])).toContain('stopping, finishing its steps (0 of 1 done)');
    const at = stepUnderWay(run)!;
    run = workflowStep(run, { type: 'step', stage: 'ship', attempt: at.attempt, step: at.id, try: at.try, result: { outcome: 'failed', reason: 'No answer.' } }, 3).run;
    expect(workflowReadText(def, [run])).toContain('the step "Say it is over" after "ship" failed: No answer.');
  });

  it('refuses a new workflow with a name already taken', async () => {
    await service.save(null, definition());
    expect((await tools.workflowPropose({ definition: definition('Other.') })).text).toContain('already a workflow called');
  });

  it('starts a run only on a yes', async () => {
    await service.save(null, definition());
    yes = false;
    expect((await tools.workflowStart({ workflow: 'Fix it', text: 'Broken.' })).text).toContain('did not start it');
    expect(await service.runs.list()).toEqual([]);
    yes = true;
    const started = await tools.workflowStart({ workflow: 'Fix it', text: 'Broken.' });
    expect(started.text).toContain('Started run w1');
    expect(started.text).toContain('share your delegation depth');
    expect((await tools.workflowList()).text).toContain('1 run in progress');
    await runner.control('w1', { type: 'stop', reason: 'Stopped by user.' });
    expect((await tools.workflowList()).text).toContain('0 runs in progress');
  });

  it('refuses a stage report from a session that is no stage', async () => {
    const r = await tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'x' });
    expect(r.isError).toBe(true);
  });
});
