// `agent_propose` and its card (agent-book/propose.ts): what it checks and refuses with the reason, the diff git makes,
// and that "Save as version N" writes the new version and removes the folded lessons in one write.
import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { SHOWN_TEXT } from '../suggestions/service.ts';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { KindContext } from '../suggestions/registry.ts';
import { AgentsBook } from './book.ts';
import { agentProposeTool, AGENT_PROPOSAL_KIND, instructionsDiff, proposalKind, type AgentProposal } from './propose.ts';
import { AgentsService } from './service.ts';

const DEF = { name: 'Kestrel Design', role: 'design', scope: 'all', runner: { agent: 'claude', model: 'opus', effort: 'high' }, fallbacks: [], servers: [], done: '', run: null };
const SCOPES = [{ projectId: 'p1', name: 'Shop', keys: ['example.org/team/shop'] }, { projectId: 'p2', name: 'Notes', keys: [] }];

async function setUp() {
  let n = 0;
  const book = new AgentsService(new AgentsBook(memoryPersistence()), () => `id${++n}`);
  const { id } = await book.create({ def: DEF, text: 'Draw first.\n\nUse the existing patterns.' });
  const lesson = await book.learn(id, { text: 'Show the empty state in both themes.', from: { kind: 'user', note: '' }, session: 's1', version: 1 });
  const other = await book.learn(id, { text: 'Keep bulk actions near the rows.', from: { kind: 'user', note: '' }, session: 's1', version: 1 });
  const keys = [lesson, other].map((l) => (l.outcome === 'quiet' ? '' : l.lesson.key));
  const shown: Record<string, unknown>[] = [];
  const tool = agentProposeTool('teacher', {
    view: () => book.view(),
    scopes: async () => SCOPES,
    runnerFor: async (role) => (role.kind === 'design' ? { preset: 'Design and Visual+' } : { agent: 'codex', model: '', effort: '' }),
    suggest: async (_sid, args) => (shown.push(args), { text: SHOWN_TEXT }),
  });
  const kind = proposalKind({ view: () => book.view(), adopt: (a, t, f) => book.adopt(a, t, f), create: (raw) => book.create(raw) });
  /** The card as it would be shown, then answered. */
  const answer = async (args: Record<string, unknown>, button: string) => {
    const proposal = await kind.propose({} as KindContext, args);
    if (proposal.type !== 'show') throw new Error('not shown');
    return kind.press({} as KindContext, { payload: proposal.draft.payload } as unknown as Suggestion, button);
  };
  return { book, id, keys, tool, shown, kind, answer };
}

describe('agent_propose', () => {
  it('proposes a new version with what changed, and saving it writes the version and removes the folded lessons together', async () => {
    const { book, id, keys, tool, shown, kind, answer } = await setUp();
    const result = await tool({ agent: 'kestrel design', instructions: 'Draw first.\n\nUse the existing patterns.\n\nShow the empty state in both themes.', folded_lessons: [keys[0]!], why: 'Folded in a lesson.' });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain('Proposed version 2 of Kestrel Design');
    const args = shown[0]!;
    expect(args.kind).toBe(AGENT_PROPOSAL_KIND);
    expect(args.diff).toContain('+Show the empty state in both themes.');
    expect(args.diff).toContain('diff --git a/version-1.md b/version-2.md');
    const card = await kind.propose({} as KindContext, args);
    expect(card).toMatchObject({ type: 'show', draft: { title: 'New instructions for Kestrel Design', detail: 'Draw first.\n\nUse the existing patterns.\n\nShow the empty state in both themes.', buttons: [{ id: 'deny', label: 'Not now' }, { id: 'save', label: 'Save as version 2', primary: true }] } });
    // Nothing is written before the user's answer.
    expect((await book.agent(id)).text.version).toBe(1);
    const pressed = await answer(args, 'save');
    expect(pressed.line).toBe("Saved Kestrel Design's instructions as version 2, and removed the 1 lesson folded into it");
    const agent = await book.agent(id);
    expect(agent.text.version).toBe(2);
    expect(agent.versions.map((v) => v.version)).toEqual([1]);
    expect(agent.lessons.map((l) => l.key)).toEqual([keys[1]]);
  });

  it('proposes a new agent on its role’s preset, for one project by name, and Not now writes nothing', async () => {
    const { book, tool, shown, answer } = await setUp();
    expect((await tool({ name: 'Shop Build', role: 'build', project: 'shop', instructions: 'Small commits.' })).isError).toBeUndefined();
    const p = shown[0]!.proposal as AgentProposal;
    expect(p).toMatchObject({ agentId: null, name: 'Shop Build', role: 'build', scope: 'example.org/team/shop', scopeName: 'Shop', runner: { agent: 'codex' }, version: 1 });
    expect(shown[0]!.diff).toBeUndefined();
    expect((await answer(shown[0]!, 'deny')).line).toBe('Did not make the agent Shop Build');
    expect((await book.view()).agents).toHaveLength(1);
    expect((await answer(shown[0]!, 'save')).line).toBe('Made the agent Shop Build (version 1)');
    expect((await book.view()).agents.find((a) => a.def.name === 'Shop Build')).toMatchObject({ def: { role: 'build', scope: 'example.org/team/shop' }, text: { text: 'Small commits.', version: 1 } });
  });

  it('refuses, with the reason, what it cannot propose', async () => {
    const { tool, keys } = await setUp();
    const refusal = async (args: Parameters<typeof tool>[0]) => {
      const r = await tool(args);
      expect(r.isError).toBe(true);
      return r.text;
    };
    expect(await refusal({ agent: 'Nobody', instructions: 'x' })).toContain('"Nobody" is not one of the account\'s agents');
    expect(await refusal({ agent: 'Kestrel Design', instructions: 'x'.repeat(12_001) })).toContain('at most 12,000 characters');
    expect(await refusal({ agent: 'Kestrel Design', instructions: `Use the token ${'ghp_' + '0123456789abcdefABCDEF0123456789abcd'} to push.` })).toContain('secret');
    expect(await refusal({ agent: 'Kestrel Design', instructions: 'Draw first.\n\nUse the existing patterns.' })).toContain('as they are now');
    expect(await refusal({ agent: 'Kestrel Design', instructions: 'New.', folded_lessons: ['nope'] })).toContain('"nope" is not a lesson');
    expect(await refusal({ name: 'X', role: 'Chef', project: 'all', instructions: 'Cook.' })).toContain('There is no role "Chef"');
    expect(await refusal({ name: 'X', role: 'build', project: 'Elsewhere', instructions: 'Go.' })).toContain('There is no project "Elsewhere"');
    expect(await refusal({ name: 'X', role: 'build', project: 'Notes', instructions: 'Go.' })).toContain('has no repository with a remote');
    expect(await refusal({ name: 'kestrel design', role: 'design', project: 'all', instructions: 'Go.' })).toContain('already an agent called "Kestrel Design"');
    expect(await refusal({ name: 'X', role: 'build', project: 'all', instructions: 'Go.', folded_lessons: [keys[0]!] })).toContain('A new agent has no lessons');
  });
});

describe('the diff', () => {
  it('is git’s unified diff, naming the versions and never a path here', async () => {
    const diff = await instructionsDiff('One.\nTwo.', 'One.\nThree.', 3, 4);
    expect(diff).toMatch(/^diff --git a\/version-3\.md b\/version-4\.md/);
    expect(diff).toContain('-Two.\n+Three.');
    expect(diff).not.toContain('kestrel-proposal-');
  });
});
