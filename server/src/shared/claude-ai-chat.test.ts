import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chatPath, offeredProjects, parseChat, parseClaudeSelection, parseConversations, parseProject, type ClaudeChat } from '@kestrel/agent-contract/shared/claude-ai-export';
import { claudeChatImport } from '@kestrel/agent-contract/shared/imported-conversation';
import { carriesOnLines, chatWentOnRefusal, isClaudeChat, notCarriedLines } from '@kestrel/agent-host/shared/imported-sessions';

const FIXTURE = join(import.meta.dirname, 'fixtures', 'claude-ai-export');
const chats = (): ClaudeChat[] => {
  const parsed = parseConversations(JSON.parse(readFileSync(join(FIXTURE, 'conversations.json'), 'utf8')));
  if ('refused' in parsed) throw new Error(parsed.refused);
  return parsed.chats;
};
const project = (file: string) => parseProject(JSON.parse(readFileSync(join(FIXTURE, 'projects', file), 'utf8')), `projects/${file}`);

describe('the export format', () => {
  it('reads a chat: its dates, messages, senders, parents and blocks', () => {
    const [menu] = chats();
    expect(menu).toMatchObject({ id: 'cccccccc-0000-4000-8000-000000000001', title: 'Cafe menu', summary: 'A menu for a small cafe.', createdAt: Date.parse('2026-05-02T09:00:00Z'), updatedAt: Date.parse('2026-05-02T09:03:05Z') });
    expect(menu!.messages[0]).toMatchObject({ id: 'm1', sender: 'human', parent: null, pasted: [{ name: 'notes.txt', text: 'Seats twelve. No fryer.' }], uploads: [{ id: 'f1', name: 'floor-plan.png' }] });
    expect(menu!.messages[1]!.content.map((b) => b.type)).toEqual(['other', 'other', 'text', 'tool_use', 'tool_result', 'other']);
  });

  it('follows the child made last at a branch, and counts the versions left out', () => {
    const { path, leftOut } = chatPath(chats()[0]!.messages);
    expect(path.map((m) => m.id)).toEqual(['m1', 'm2', 'm3b', 'm4b']);
    expect(leftOut).toBe(1);
  });

  it('refuses what is not a chat or a Project, saying why', () => {
    expect(parseConversations({})).toEqual({ refused: 'conversations.json is not a list of chats.' });
    expect(parseChat({ uuid: 'c1', name: 'x', created_at: '2026-01-01T00:00:00Z', chat_messages: [{ uuid: 'm', sender: 'robot', created_at: '2026-01-01T00:00:00Z' }] })).toMatchObject({ reason: 'The chat c1 could not be read: message m has no sender (human or assistant).' });
    expect(parseProject([], 'projects/x.json')).toEqual({ refused: 'projects/x.json is not a Project.' });
  });

  it('offers every Project but the starter one', () => {
    const all = ['dddddddd-0000-7000-8000-000000000001.json', 'dddddddd-0000-7000-8000-000000000002.json'].map(project);
    expect(offeredProjects(all.filter((p) => !('refused' in p)) as never).map((p: { name: string }) => p.name)).toEqual(['Cafe']);
  });

  it('checks a selection from the export', () => {
    expect(parseClaudeSelection({ paths: ['/x/conversations-000.zip'], chats: ['c1', 'c1'], projects: [{ id: 'p1', into: null }, { id: 'p2', into: 'wren' }] })).toEqual({ claude: { paths: ['/x/conversations-000.zip'], chats: ['c1'], projects: [{ id: 'p1', into: null }, { id: 'p2', into: 'wren' }] } });
    expect(parseClaudeSelection({ paths: ['conversations-000.zip'], chats: ['c1'] })).toMatchObject({ reason: expect.stringMatching(/full path/) });
    expect(parseClaudeSelection({ paths: ['/x'], chats: [], projects: [] })).toEqual({ reason: 'Choose at least one chat or Project to import.' });
    expect(parseClaudeSelection({ paths: ['/x'], projects: [{ id: 'p1' }] })).toMatchObject({ reason: expect.stringMatching(/new project or which project/) });
  });
});

describe('claudeChatImport', () => {
  it('draws text, a tool call with its result, and the user’s messages with their times; leaves out thinking, budgets and injected blocks', () => {
    const { actions } = claudeChatImport(chats()[0]!);
    expect(actions).toEqual([
      { action: { type: 'user', id: 'user-m1', text: 'Plan a menu for a small cafe.' }, at: Date.parse('2026-05-02T09:00:00Z') },
      { action: { type: 'message', id: 'm2-0', text: 'Here is a first menu.', delta: '', done: true }, at: Date.parse('2026-05-02T09:00:05Z') },
      { action: { type: 'tool', id: 'm2-tool-t1', name: 'create_file', summary: 'Creating menu.md', status: 'finished', detail: 'File created.' }, at: Date.parse('2026-05-02T09:00:05Z') },
      { action: { type: 'user', id: 'user-m3b', text: 'Add prices in euros, and a drinks list.' }, at: Date.parse('2026-05-02T09:03:00Z') },
      { action: { type: 'message', id: 'm4b-0', text: 'Soup 6, toast 4. Tea 3, coffee 3.', delta: '', done: true }, at: Date.parse('2026-05-02T09:03:05Z') },
      { action: { type: 'settled' }, at: Date.parse('2026-05-02T09:03:05Z') },
    ]);
    expect(JSON.stringify(actions)).not.toMatch(/Today is Saturday|Keep it short/);
  });

  it('counts what the export did not carry, and keeps pasted text for the message it was on', () => {
    const chat = claudeChatImport(chats()[0]!);
    expect(chat.notCarried).toEqual({ pictures: 1, files: 1, versions: 1 });
    expect(chat.pasted).toEqual([{ actionId: 'user-m1', name: 'notes.txt', text: 'Seats twelve. No fryer.' }]);
    expect(claudeChatImport(chats()[1]!).notCarried).toEqual({ pictures: 0, files: 0, versions: 0 });
  });

  it('keeps a message of pasted text alone, named by its files', () => {
    const chat = chats()[1]!;
    const pastedOnly = { ...chat, messages: [{ ...chat.messages[0]!, content: [], pasted: [{ name: 'list.txt', text: 'a, b' }] }] };
    expect(claudeChatImport(pastedOnly).actions[0]!.action).toEqual({ type: 'user', id: 'user-n1', text: 'list.txt' });
  });
});

describe('the card’s words', () => {
  it('names what was not carried, with counts, only what is true', () => {
    expect(notCarriedLines({ pictures: 2, files: 1, versions: 1 })).toEqual(['2 pictures and 1 file were not in the export.', '1 earlier version of a message was left out.']);
    expect(notCarriedLines({ pictures: 1, files: 0, versions: 3 })).toEqual(['1 picture was not in the export.', '3 earlier versions of messages were left out.']);
    expect(notCarriedLines({ pictures: 0, files: 0, versions: 0 })).toEqual([]);
    expect(notCarriedLines(undefined)).toEqual([]);
  });

  it('says which chat a session carries on, and how much the file left out', () => {
    expect(carriesOnLines('Cafe menu', 0)).toEqual(['Carries on “Cafe menu”: the earlier conversation is attached to the first message.']);
    expect(carriesOnLines('Cafe menu', 40)[1]).toBe('The chat was too long for one file, so its first 40 messages were left out of it.');
    expect(chatWentOnRefusal('Cafe menu', 'Prices')).toBe('“Cafe menu” went on in “Prices”. Write there: this chat is kept as it was.');
    expect(isClaudeChat({ importedFrom: { origin: 'Claude' } })).toBe(true);
    expect(isClaudeChat({ importedFrom: { origin: 'Claude Code' } })).toBe(false);
  });
});
