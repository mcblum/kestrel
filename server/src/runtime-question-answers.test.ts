// An answered question card keeps what was answered to each question, beside its one-line `resolved`, so the
// transcript's Questions & answers receipt pairs them after a reload (shared/question-replies.ts). A cancelled
// card keeps none.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { InputRequest } from '@kestrel/agent-contract';
import { memoryPersistence } from './persistence/memory.ts';
import { SessionRuntime } from './runtime.ts';
import { questionReplies } from './shared/question-replies.ts';
import { FakeAgents } from './test-agent.ts';
import { Workspace } from './workspace.ts';

const CARD: InputRequest = {
  id: 'q1', kind: 'question', title: 'Two questions', detail: '', tool: 'AskUserQuestion', options: [],
  questions: [
    { question: 'Who is it for?', options: [{ label: 'People' }, { label: 'Developers' }] },
    { question: 'Which examples?', multi: true, options: [{ label: 'Returning' }, { label: 'Folding' }] },
  ],
};

async function asked() {
  const workspace = new Workspace(memoryPersistence());
  const agents = new FakeAgents();
  agents.hold = true;
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'kestrel-answers-')));
  const runtime = new SessionRuntime(workspace, { claude: agents.adapter() }, data);
  const session = await runtime.start({ agent: 'claude', projectId: null, prompt: 'ask me' });
  await agents.settled();
  agents.turns[0]!.emit({ type: 'needs-input', request: CARD });
  await runtime.idle(session.id);
  const card = () => runtime.overlay(session.id)!.messages.find((m) => m.input?.id === 'q1')!.input!;
  return { workspace, agents, runtime, session, card };
}

describe('an answered question card', () => {
  it('keeps each answer, a choice and typed text alike, and they survive the stored conversation', async () => {
    const { workspace, runtime, session, card, agents } = await asked();
    const answers = { 'Who is it for?': 'People', 'Which examples?': 'Returning, my own' };
    await runtime.answer(session.id, 'q1', { answers });
    expect(card().answers).toEqual(answers);
    agents.turns[0]!.done();
    await runtime.idle(session.id);
    const stored = (await workspace.storedDetail(session.id))!.messages.find((m) => m.input?.id === 'q1')!.input!;
    expect(stored.answers).toEqual(answers);
    expect(questionReplies(stored)!.map((r) => r.reply)).toEqual(['People', 'Returning, my own']);
  });

  it('keeps none when it is cancelled, and stays the cancelled receipt', async () => {
    const { runtime, session, card } = await asked();
    await runtime.answer(session.id, 'q1', { cancelled: true, answers: { 'Who is it for?': 'People' } });
    expect(card().answers).toBeUndefined();
    expect(card().resolved).toBe('Cancelled');
    expect(questionReplies(card())).toBeNull();
  });
});
