// Options at start, conditions and gates that ask, end to end through the real runtime and the scripted test agent
// (Factories design, section 15, "Options at start, conditions and gates that ask"): Matt's two paths through one
// workflow chosen by an option given to workflow_start ("open a draft, review, if it passes mark as ready" and "review,
// once ready open a request"); a gate whose form is answered on its card, picks its way and is read by a later stage's
// `only`; a required field left empty refused; a start that waits for its options on the card; and a design stage's
// outcome (sent back once) read by a later stage.
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { DESIGN_ANSWER, DESIGN_KIND } from '@kestrel/agent-contract/shared/design-review';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
import { CONTINUE, GATE_KIND } from './gate-kind.ts';
import { turnFactoriesOn } from '../test-factories.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

let quiets: Quiescent[] = [];
beforeEach(() => {
  quiets = [];
});
const quiet = (check: () => boolean | Promise<boolean>, what = 'condition') => whenQuiet(check, what, ...quiets);

const who: WhoDoesWhat = {
  presets: [{ id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false }],
  roles: { design: 'astra', build: 'astra', review: null },
  instruction: '',
};

/** Matt's two paths: the option says whether a draft is opened before the review or the request after it. */
const shipping = {
  name: 'Shipping',
  options: [{ id: 'order', label: 'Order', kind: 'choice', values: [{ id: 'draft', label: 'Draft first' }, { id: 'review', label: 'Review first' }], required: true }],
  start: 'draft',
  stages: {
    draft: { does: { role: 'build' }, prompt: 'Open a draft request.', only: { field: 'order', equals: 'draft' }, to: [{ stage: 'review', when: 'The draft is open.' }] },
    review: { does: { role: 'build' }, prompt: 'Review the change.', to: [
      { stage: 'ready', when: 'It passes.', if: { field: 'order', equals: 'draft' } },
      { stage: 'open', when: 'It passes.', if: { field: 'order', equals: 'review' } },
    ] },
    ready: { does: { gate: true }, prompt: 'Mark the draft ready?', form: [
      { id: 'note', label: 'Note', kind: 'text', required: true },
      { id: 'announce', label: 'Announce it', kind: 'toggle' },
    ], to: [{ stage: 'announce', when: 'Mark it ready.' }] },
    announce: { does: { role: 'build' }, prompt: 'Announce the release.', only: { field: 'ready.announce', on: true }, to: [{ stage: 'end', when: 'Announced.' }] },
    open: { does: { role: 'build' }, prompt: 'Open the request.', to: [{ stage: 'end', when: 'It is open.' }] },
  },
  limits: { stages: 12, minutes: 60 },
};

/** A design stage, then a stage that runs only when the design was sent back. */
const drawing = {
  name: 'Drawing',
  start: 'design',
  stages: {
    design: { does: { role: 'design' }, prompt: 'Draw the fix.', retries: 0, to: [{ stage: 'recheck', when: 'The design is approved.' }] },
    recheck: { does: { role: 'build' }, prompt: 'Check the redraw against the first notes.', only: { not: { field: 'design.sentBack', equals: 0 } }, to: [{ stage: 'end', when: 'Checked.' }] },
  },
  limits: { stages: 10, minutes: 60 },
};

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-options-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, {});
  await turnFactoriesOn(runtime);
  const project = await runtime.registerProject(makeRepoWithOrigin('app'), 'app');
  await runtime.factories.create({ name: 'App', projects: ['example.org/team/app'] });
  await runtime.whoDoesWhat.set(who);
  await runtime.workflows.save(null, shipping);
  await runtime.workflows.save(null, drawing);
  const run = async () => (await runtime.workflows.view()).runs[0];
  const cards = (id: string, kind: string): Suggestion[] => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion?.kind === kind ? [m.suggestion] : [])) ?? [];
  const open = (id: string, kind: string) => cards(id, kind).find((c) => c.state === 'open');
  return { runtime, project, codex, claude, run, cards, open };
}

type W = Awaited<ReturnType<typeof world>>;

/** The stages' agent: reports the first way its opening offers; a design stage draws, and reports once it looks right. */
function stages(w: W) {
  const ran: string[] = [];
  const openings: Record<string, string> = {};
  let passes = 0;
  w.codex.script = async (turn: Turn) => {
    const tools = turn.options.tools;
    const stage = /\((\w+)\) of the workflow/.exec(turn.text)?.[1];
    if (stage) {
      ran.push(stage);
      openings[stage] = turn.text;
    }
    if (stage !== 'design' && stage) {
      const to = /^- "(\w+)"/m.exec(turn.text)![1]!;
      await tools.stageReport({ outcome: 'done', to, headline: 'Stage reported', summary: `Did ${stage}.` });
      turn.emit({ type: 'message', id: `t${turn.n}`, text: 'Reported.', delta: '', done: true });
      return;
    }
    if (turn.text.includes('looks right')) {
      await tools.stageReport({ outcome: 'done', to: 'recheck', headline: 'Stage reported', summary: 'The approved design.' });
      turn.emit({ type: 'message', id: `d${turn.n}`, text: 'Reported.', delta: '', done: true });
      return;
    }
    passes++;
    const shot = 'design.png';
    writeFileSync(join(turn.options.directory, shot), Buffer.from([0x89, 0x50, 0x4e, 0x47, passes]));
    await tools.sendFile({ path: shot, caption: `Pass ${passes}` });
    turn.emit({ type: 'message', id: `d${turn.n}`, text: 'Here is the design.', delta: '', done: true });
  };
  return { ran, openings, passes: () => passes };
}

/** The lead: a Claude session that starts the workflow with the options given. */
async function lead(w: W, workflow: string, options?: Record<string, unknown>): Promise<string> {
  w.claude.script = async (turn) => {
    if (turn.n === 1) await turn.options.tools.workflowStart({ workflow, text: 'Ship the settings fix.', ...(options ? { options } : {}) });
  };
  return (await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: `Run ${workflow}`, permission: 'auto', byUser: true })).id;
}

describe('workflows with options, conditions and gates that ask', () => {
  it('"review, once ready open a request": the draft is left out and the review goes on to open the request', async () => {
    const w = await world();
    const script = stages(w);
    await lead(w, 'Shipping', { order: 'review' });
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    const run = (await w.run())!;
    expect(script.ran).toEqual(['review', 'open']);
    expect(run.options).toEqual({ order: 'review' });
    expect(run.history[0]).toMatchObject({ stage: 'draft', outcome: 'left out', summary: expect.stringContaining('Order is Review first. This stage requires Draft first.') });
    expect(script.openings.review).toContain('- Order: Review first');
    expect(script.openings.review).not.toContain('"ready"');
  });

  it('"open a draft, review, if it passes mark as ready": the gate\'s form is answered on its card and read by a later stage', async () => {
    const w = await world();
    const script = stages(w);
    const id = await lead(w, 'Shipping', { order: 'draft' });
    await quiet(() => !!w.open(id, GATE_KIND), 'the gate card');
    expect(script.ran).toEqual(['draft', 'review']);
    const card = w.open(id, GATE_KIND)!;
    expect(card.buttons.map((b) => b.id)).toEqual([CONTINUE]);
    expect(card.payload).toMatchObject({ stage: 'ready', auto: true, form: [{ id: 'note' }, { id: 'announce' }] });

    // The required note left empty is refused, naming it, and the card stays open.
    await expect(w.runtime.suggestions.answer(id, card.id, CONTINUE, undefined, undefined, JSON.stringify({ announce: true }))).rejects.toThrow('"Note" (note) is required.');
    expect(w.open(id, GATE_KIND)?.id).toBe(card.id);

    await w.runtime.suggestions.answer(id, card.id, CONTINUE, undefined, undefined, JSON.stringify({ note: 'Ready after the fix.', announce: true }));
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    const run = (await w.run())!;
    expect(script.ran).toEqual(['draft', 'review', 'announce']);
    expect(run.answers.ready).toEqual({ note: 'Ready after the fix.', announce: true });
    expect(script.openings.announce).toContain(`- At "${run.def.stages.ready!.name}": Note: Ready after the fix.`);
  });

  it('a start with no answer for a required option waits for it on a card, and starts once it is answered', async () => {
    const w = await world();
    const script = stages(w);
    const id = await lead(w, 'Shipping');
    await quiet(() => !!w.open(id, GATE_KIND), 'the options card');
    expect(await w.run()).toMatchObject({ state: 'waiting', at: null, startWait: { given: {} } });
    const card = w.open(id, GATE_KIND)!;
    expect(card.payload).toMatchObject({ options: true });
    expect(card.buttons).toEqual([expect.objectContaining({ id: CONTINUE, label: 'Start run' })]);
    await w.runtime.suggestions.answer(id, card.id, CONTINUE, undefined, undefined, JSON.stringify({ order: 'review' }));
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    expect(script.ran).toEqual(['review', 'open']);
    expect((await w.run())!.options).toEqual({ order: 'review' });
  });

  it('a design sent back once is recorded on the run, and a later stage that runs only then runs', async () => {
    const w = await world();
    const script = stages(w);
    const id = await lead(w, 'Drawing');
    await quiet(() => !!w.open(id, DESIGN_KIND), 'the design card');
    const first = w.open(id, DESIGN_KIND)!;
    await w.runtime.suggestions.answer(id, first.id, DESIGN_ANSWER.sendBack, undefined, undefined, 'Make the button larger.');
    await quiet(() => script.passes() === 2 && w.open(id, DESIGN_KIND)?.id !== first.id && !!w.open(id, DESIGN_KIND), 'the redraw');
    await w.runtime.suggestions.answer(id, w.open(id, DESIGN_KIND)!.id, DESIGN_ANSWER.approve);
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    const run = (await w.run())!;
    // One drawing, redrawn under the same name after its note: counted once, and as revised.
    expect(run.answers.design).toEqual({ outcome: 'approved', sentBack: 1, failures: 0, drawings: 1, revisedDrawings: 1 });
    expect(script.ran.at(-1)).toBe('recheck');
  });
});
