// A stage that asks the user, end to end through the real runtime and the scripted test agent (Factories design,
// section 15, "A stage that asks"): a bug-report workflow whose triage stage asks a question with next_step, waits past
// its time limit without failing, is answered in its session and finishes; and whose design stage shows its design on
// the design card and waits there: approved, sent back and then approved, or put away (paused, and taken up again).
import { writeFileSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StartOptions } from '@kestrel/agent-contract';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { DESIGN_ANSWER, DESIGN_KIND } from '@kestrel/agent-contract/reviews';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { WhoDoesWhat } from '@kestrel/agent-contract';
import { FakeAgents, type Quiescent, type Turn, whenQuiet } from '../test-agent.ts';
import { makeRepoWithOrigin } from '../test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from '../test-timeouts.ts';
import { Workspace } from '../workspace.ts';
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

/** Triage a bug report (a build role), then a design stage; triage has five minutes and no retries. */
const definition = {
  name: 'Bug reports',
  start: 'triage',
  stages: {
    triage: { does: { role: 'build' }, prompt: 'Triage the report: is it accurate, and not already reported under another name?', timeoutMinutes: 5, retries: 0, to: [{ stage: 'design', when: 'It is real and new.' }, { stage: 'end', when: 'It is already reported.' }] },
    design: { does: { role: 'design' }, prompt: 'Draw the fix.', retries: 0, to: [{ stage: 'end', when: 'The design is approved.' }] },
  },
  limits: { stages: 10, minutes: 60 },
};

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const opencode = new FakeAgents();
  quiets.push(workspace, claude, codex, opencode);
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-asks-')));
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter(), opencode: opencode.adapter() }, dataDir, {});
  await turnFactoriesOn(runtime);
  const project = await runtime.registerProject(makeRepoWithOrigin('app'), 'app');
  // Its factory: agents and workflows belong to one (Factories design, section 16).
  await runtime.factories.create({ name: 'App', projects: ['example.org/team/app'] });
  await runtime.whoDoesWhat.set(who);
  await runtime.workflows.save(null, definition);
  const run = async () => (await runtime.workflows.view()).runs[0];
  const designCards = (id: string): Suggestion[] => runtime.overlay(id)?.messages.flatMap((m) => (m.suggestion?.kind === DESIGN_KIND ? [m.suggestion] : [])) ?? [];
  return { workspace, claude, codex, runtime, project, run, designCards };
}

type W = Awaited<ReturnType<typeof world>>;

/**
 * The stages' agent (Codex, by Who does what): which stage a turn is told by its session's first turn. Triage asks once
 * with next_step and reports after the answer; the design stage draws a picture each pass and reports once told its
 * design looks right.
 */
function stages(w: W, opts: { triageAsks?: boolean } = {}) {
  const stageOf = new WeakMap<StartOptions, 'triage' | 'design'>();
  const said: string[] = [];
  let passes = 0;
  w.codex.script = async (turn: Turn) => {
    said.push(turn.text);
    if (turn.text.includes('(triage) of the workflow')) stageOf.set(turn.options, 'triage');
    if (turn.text.includes('(design) of the workflow')) stageOf.set(turn.options, 'design');
    const tools = turn.options.tools;
    const stage = stageOf.get(turn.options);
    if (stage === 'triage') {
      if (opts.triageAsks !== false && !said.some((t) => t.includes('Firefox'))) {
        await tools.nextStep({ recap: 'It looks real: the save button does nothing.', ask: 'Which browser did you see it in?' });
        turn.emit({ type: 'message', id: `t${turn.n}`, text: 'Which browser?', delta: '', done: true });
        return;
      }
      await tools.stageReport({ outcome: 'done', to: 'design', headline: 'Stage reported', summary: 'Real and new: Firefox only.' });
      turn.emit({ type: 'message', id: `t${turn.n}`, text: 'Reported.', delta: '', done: true });
      return;
    }
    if (stage === 'design') {
      if (turn.text.includes('looks right')) {
        await tools.stageReport({ outcome: 'done', to: 'end', headline: 'Stage reported', summary: 'The approved design.' });
        turn.emit({ type: 'message', id: `d${turn.n}`, text: 'Reported.', delta: '', done: true });
        return;
      }
      passes++;
      const shot = `design-${passes}.png`;
      writeFileSync(join(turn.options.directory, shot), Buffer.from([0x89, 0x50, 0x4e, 0x47, passes]));
      await tools.sendFile({ path: shot, caption: `Pass ${passes}` });
      turn.emit({ type: 'message', id: `d${turn.n}`, text: 'Here is the design.', delta: '', done: true });
    }
  };
  return { said, passes: () => passes };
}

async function started(w: W): Promise<string> {
  w.claude.script = async (turn) => {
    if (turn.n === 1) await turn.options.tools.workflowStart({ workflow: 'Bug reports', text: 'User report: the save button does nothing.' });
  };
  const session = await w.runtime.start({ agent: 'claude', projectId: w.project.id, prompt: 'Handle this bug report', permission: 'auto', byUser: true });
  return session.id;
}

/** The stage's session the run waits on. */
const askingSession = async (w: W): Promise<string> => (await w.run())!.ask!.session!;

describe('a workflow stage that asks the user', () => {
  it('triage asks, waits past its time limit without failing, is answered in its session and finishes', async () => {
    const w = await world();
    const script = stages(w);
    await started(w);
    await quiet(async () => (await w.run())?.state === 'waiting', 'triage asks');
    const asked = (await w.run())!;
    expect(asked).toMatchObject({ at: 'triage', ask: { kind: 'question', line: 'Which browser did you see it in?' } });
    expect(script.said[0]).toContain('Call stage_report only when your stage is really finished.');

    // Hours pass: the stage's five minutes and the workflow's sixty do not count while it waits.
    const later = Date.now() + 3 * 60 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await w.runtime.workflowRunner.act(asked.id, { type: 'timeout' });
    } finally {
      clock.mockRestore();
    }
    expect((await w.run())!.state).toBe('waiting');

    // The user answers in the triage session, as they answer any session.
    await w.runtime.reply(await askingSession(w), 'Firefox, on the settings page.');
    await quiet(async () => (await w.run())?.at === 'design' && (await w.run())?.state === 'waiting', 'on to the design');
    const run = (await w.run())!;
    expect(run.history.filter((h) => h.stage === 'triage').map((h) => h.outcome)).toEqual(['asked', 'replied', 'done']);
    expect(run.stages.triage!.tries).toBe(1);
  });

  it('a design stage waits on its card; "Looks right" has the designer report, and the run finishes', async () => {
    const w = await world();
    stages(w, { triageAsks: false });
    const lead = await started(w);
    await quiet(() => w.designCards(lead).some((c) => c.state === 'open'), 'the design card');
    expect(await w.run()).toMatchObject({ state: 'waiting', at: 'design', ask: { kind: 'design' } });
    const card = w.designCards(lead).find((c) => c.state === 'open')!;
    await w.runtime.suggestions.answer(lead, card.id, DESIGN_ANSWER.approve);
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
    expect((await w.run())!.history.at(-1)).toMatchObject({ stage: 'design', outcome: 'done', to: 'end' });
    // Looks right had the designer report: no further card was raised for that turn.
    expect(w.designCards(lead).filter((c) => c.state === 'open')).toEqual([]);
  });

  it('a design sent back waits on the redraw, then on the user again, and goes on once approved', async () => {
    const w = await world();
    const script = stages(w, { triageAsks: false });
    const lead = await started(w);
    await quiet(() => w.designCards(lead).some((c) => c.state === 'open'), 'the design card');
    const first = w.designCards(lead).find((c) => c.state === 'open')!;
    await w.runtime.suggestions.answer(lead, first.id, DESIGN_ANSWER.sendBack, undefined, undefined, 'Make the button larger.');
    await quiet(() => script.passes() === 2 && w.designCards(lead).some((c) => c.state === 'open' && c.id !== first.id), 'the redraw');
    // The lead has the note for its next turn, and gets no turn for it: it hears how the run ends.
    expect(w.runtime.recordOf(lead)!.recordedReports.join('\n')).toContain('Make the button larger.');
    const run = (await w.run())!;
    expect(run).toMatchObject({ state: 'waiting', at: 'design', ask: { kind: 'design' } });
    expect(run.history.filter((h) => h.stage === 'design').map((h) => h.outcome)).toEqual(['asked', 'replied', 'asked']);
    const second = w.designCards(lead).find((c) => c.state === 'open')!;
    await w.runtime.suggestions.answer(lead, second.id, DESIGN_ANSWER.approve);
    await quiet(async () => (await w.run())?.state === 'ended', 'the end');
  });

  it('a design put away pauses the run at its stage with the reason; resumed, it waits on the user again', async () => {
    const w = await world();
    stages(w, { triageAsks: false });
    const lead = await started(w);
    await quiet(() => w.designCards(lead).some((c) => c.state === 'open'), 'the design card');
    const card = w.designCards(lead).find((c) => c.state === 'open')!;
    await w.runtime.suggestions.dismiss(lead, card.id);
    await quiet(async () => (await w.run())?.state === 'paused', 'paused');
    const paused = (await w.run())!;
    expect(paused).toMatchObject({ at: 'design', reason: expect.stringContaining('put the design away') });
    await w.runtime.workflowRunner.control(paused.id, { type: 'resume' });
    expect(await w.run()).toMatchObject({ state: 'waiting', at: 'design', reason: null });
  });
});
