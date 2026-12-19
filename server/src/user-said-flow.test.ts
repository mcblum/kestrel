// The user's own words reach a Design part through the runtime (issue 145, part 2; shared/user-said.ts): down two levels
// with their image, as a snapshot taken when each session starts, recorded but not shown on a child that is not a Design
// part, said plainly when nobody typed anything, and the same for a guest and for a Design part's fallback.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { designerText } from '@kestrel/agent-host/shared/design-work';
import { NOTHING_TYPED, USER_SAID_END, USER_SAID_HEADING } from '@kestrel/agent-contract/shared/user-said';
import type { WhoDoesWhat } from '@kestrel/agent-contract/shared/who-does-what';
import { FakeAgents, type Quiescent, until, whenQuiet, type Turn } from './test-agent.ts';
import { makeRepo } from './test-repo.ts';
import { GIT_TEST_TIMEOUT_MS } from './test-timeouts.ts';
import { Workspace } from './workspace.ts';

vi.setConfig({ testTimeout: GIT_TEST_TIMEOUT_MS });

const who: WhoDoesWhat = {
  presets: [{ id: 'astra', name: 'Astra', agent: 'codex', model: 'gpt-6.2-astra', effort: 'high', fast: false }],
  roles: { design: 'astra', build: null, review: null },
  instruction: '',
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/** Every server and agent of the test: what `waitFor` waits out. */
let quiets: Quiescent[] = [];
/** The background work waited out, then `ready` must hold (test-agent.ts `whenQuiet`). */
const waitFor = (ready: () => boolean | Promise<boolean>, what: string) => whenQuiet(ready, what, ...quiets);
/** For the test that holds an agent's script open at a gate: a held script never settles, so this one polls. */
const whileHeld = (ready: () => boolean | Promise<boolean>, what: string) => until(ready, what);

async function world() {
  const workspace = new Workspace(memoryPersistence());
  const claude = new FakeAgents();
  const codex = new FakeAgents();
  const runtime = new SessionRuntime(workspace, { claude: claude.adapter(), codex: codex.adapter() }, realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-said-'))));
  const app = await runtime.registerProject(makeRepo(), 'app');
  const web = await runtime.registerProject(makeRepo(), 'web');
  await runtime.whoDoesWhat.set(who);
  quiets = [workspace, claude, codex];
  const image = (draftId: string) => ({ draftId, ids: [runtime.attachments.saveDraft(draftId, { name: 'sketch.png' }, PNG).id] });
  return { workspace, claude, codex, runtime, app, web, image };
}

/** A gate a script waits on until the test opens it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

describe('the user\'s words, carried to a Design part', () => {
  it('reach a designer two levels down, verbatim with their image, as they were when each session started', async () => {
    const { workspace, claude, codex, runtime, app, image } = await world();
    const leadMay = gate();
    const answers: string[] = [];
    claude.script = async (turn: Turn) => {
      if (turn.text.startsWith('Make the settings page calm')) answers.push((await turn.options.tools.delegate({ tasks: [{ project: 'web', brief: 'Lead the settings redesign.', title: 'Settings lead' }] })).text);
      if (turn.text === 'Lead the settings redesign.') {
        await leadMay.opened;
        answers.push((await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Draw the settings page.', role: 'design', title: 'Settings look' }] })).text);
      }
    };
    const typed = 'Make the settings page calm, like a page in a book.\n\n```\n.row { gap: 4px }\n```';
    const orchestrator = await runtime.start({ agent: 'claude', projectId: app.id, prompt: typed, permission: 'auto', byUser: true, draft: image('d1') });
    await whileHeld(() => claude.starts.length === 2, 'the lead');
    const lead = claude.starts[1]!;
    const leadId = [...(await workspace.state()).sessions].find((s) => s.id !== orchestrator.id)!.id;

    // The lead is not a Design part: it records the words and is not shown them.
    expect(lead.prompt).toBe('Lead the settings redesign.');
    expect(lead.prompt).not.toContain(USER_SAID_HEADING);
    expect(runtime.recordOf(leadId)!.userSaid!.messages.map((m) => m.text)).toEqual([typed]);
    expect(runtime.recordOf(leadId)!.userSaid!.messages[0]!.images).toHaveLength(1);

    // The user writes to the orchestrator about other work after the lead started: the lead's snapshot does not change.
    await runtime.reply(orchestrator.id, 'Also, rename the Docs project.');
    leadMay.open();
    await whileHeld(() => codex.starts.length === 1, 'the designer');
    const designer = codex.starts[0]!.prompt;
    expect(designer.indexOf(designerText())).toBe(0);
    expect(designer).toContain(`${USER_SAID_HEADING}\n`);
    expect(designer).toContain(typed);
    expect(designer).not.toContain('rename the Docs project');
    expect(designer.indexOf(USER_SAID_END)).toBeLessThan(designer.indexOf('Draw the settings page.'));
    expect(designer.endsWith('Draw the settings page.')).toBe(true);
    // The image went with the first message, a copy of the same file, stored with the designer.
    await whileHeld(() => codex.turns.length === 1, 'the designer\'s first turn');
    const sent = codex.turns[0]!.attachments;
    expect(sent.map((a) => [a.name, a.kind])).toEqual([['sketch.png', 'image']]);
    const designerId = (await workspace.state()).sessions.find((s) => s.agent === 'codex')!.id;
    expect(sent[0]!.file.startsWith(runtime.attachments.sessionDir(designerId))).toBe(true);
    expect(answers.every((a) => !a.startsWith('The user declined'))).toBe(true);
  });

  it('say plainly that the user typed nothing when nobody up the chain did', async () => {
    const { claude, codex, runtime, app } = await world();
    claude.script = async (turn: Turn) => {
      if (turn.text === 'Work this ticket: PLAT-12') await turn.options.tools.delegate({ tasks: [{ project: 'web', brief: 'Draw it.', role: 'design' }] });
    };
    // A start Kestrel made (a ticket's, a review's): not typed by the user.
    await runtime.start({ agent: 'claude', projectId: app.id, prompt: 'Work this ticket: PLAT-12', permission: 'auto' });
    await waitFor(() => codex.starts.length === 1, 'the designer');
    expect(codex.starts[0]!.prompt).toBe(`${designerText()}\n\n${USER_SAID_HEADING}\n${NOTHING_TYPED}\n\nDraw it.`);
  });

  it('reach a Design guest in the caller\'s own worktree, after where it is and before the brief', async () => {
    const { claude, codex, runtime, app } = await world();
    claude.script = async (turn: Turn) => {
      if (turn.text === 'Restyle the inputs, they shout.') await turn.options.tools.delegate({ tasks: [{ project: 'app', brief: 'Restyle the inputs.', role: 'design' }] });
    };
    await runtime.start({ agent: 'claude', projectId: app.id, prompt: 'Restyle the inputs, they shout.', permission: 'auto', byUser: true });
    await waitFor(() => codex.starts.length === 1, 'the guest');
    const prompt = codex.starts[0]!.prompt;
    expect(prompt).toMatch(/^You are doing the Design part of the task of the session/);
    expect(prompt.indexOf(designerText())).toBeLessThan(prompt.indexOf(USER_SAID_HEADING));
    expect(prompt).toContain('Restyle the inputs, they shout.');
    expect(prompt.endsWith(`${USER_SAID_END}\n\nRestyle the inputs.`)).toBe(true);
  });
});
