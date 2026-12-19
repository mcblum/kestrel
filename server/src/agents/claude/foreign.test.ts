// Claude's import capability against made-up sessions (fixtures/foreign-session.json): the SDK's
// calls are replaced, Claude Desktop's index is given, and nothing on this computer is read.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { Refused } from '@kestrel/agent-contract/refused';
import type { KestrelOwn } from '@kestrel/agent-contract/shared/foreign-sessions';
import { applyToTranscript } from '../../transcript.ts';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { desktopMetaOf, desktopSessionsDir, readDesktopIndex, type DesktopMeta } from '@kestrel/provider-claude/adapter/desktop-sessions';
import { claudeForeign, type ClaudeStore } from '@kestrel/provider-claude/adapter/foreign';
import fixture from './fixtures/foreign-session.json' with { type: 'json' };

const SESSIONS = fixture.sessions as SDKSessionInfo[];
const MESSAGES = fixture.messages as unknown as Record<string, SessionMessage[]>;
const DESKTOP = new Map(Object.entries(fixture.desktop as Record<string, DesktopMeta>));
const OWN: KestrelOwn = { agentSessionIds: new Set(['c-kestrel-known']), dataDirs: ['/data/kestrel', '/data/kestrel-dev'] };

function store(listed: { options?: unknown } = {}): ClaudeStore {
  return {
    listSessions: async (options) => {
      listed.options = options;
      return SESSIONS;
    },
    getSessionInfo: async (id) => SESSIONS.find((s) => s.sessionId === id),
    getSessionMessages: async (id) => MESSAGES[id] ?? [],
  };
}

const drawn = (actions: Awaited<ReturnType<ReturnType<typeof claudeForeign>['read']>>): ChatMessage[] => actions.reduce<ChatMessage[]>((messages, action) => applyToTranscript(messages, action, '').messages, []);

describe('Claude: sessions Kestrel did not start', () => {
  it('says whether a session is still there, by the SDK’s own lookup', async () => {
    const foreign = claudeForeign(store(), async () => DESKTOP);
    expect(await foreign.has('c-bakery')).toBe(true);
    expect(await foreign.has('c-deleted')).toBe(false);
    const broken = claudeForeign({ ...store(), getSessionInfo: async () => Promise.reject(new Error('EACCES')) }, async () => DESKTOP);
    await expect(broken.has('c-bakery')).rejects.toThrow('Kestrel could not ask Claude Code for this session: EACCES');
  });

  it('lists the sessions a person made, newest first, with Desktop’s title, starred and archived, and leaves Kestrel’s own out', async () => {
    const asked: { options?: unknown } = {};
    const found = await claudeForeign(store(asked), async () => DESKTOP).list(OWN);
    expect(asked.options).toEqual({ includeProgrammatic: false });
    expect(found.map((s) => s.id)).toEqual(['c-garden', 'c-bakery', 'c-renamed', 'c-nofolder']);
    expect(found[0]).toEqual({ id: 'c-garden', title: 'Garden watering', folder: '/work/garden', createdAt: 1790001000000, updatedAt: 1790002000000, archived: true, starred: true, origin: 'Claude Desktop' });
    expect(found[1]).toEqual({ id: 'c-bakery', title: 'Price list for the menu', folder: '/work/bakery', branch: 'price-list', createdAt: 1790000000000, updatedAt: 1790000600000, origin: 'Claude Code' });
    expect(found[2]).toMatchObject({ title: 'A name the user gave', createdAt: 1789990000000 });
    expect(found[3]).toMatchObject({ title: 'Tell me a joke.', folder: null });
  });

  it('still lists every session when Claude Desktop’s files cannot be read', async () => {
    const found = await claudeForeign(store(), async () => Promise.reject(new Error('unreadable'))).list(OWN);
    expect(found).toHaveLength(4);
    expect(found.every((s) => s.origin === 'Claude Code' && !s.starred && !s.archived)).toBe(true);
    expect(found[0]).toMatchObject({ id: 'c-garden', title: 'Watering schedule' });
  });

  it('reads a batch in the order given, says why one is gone without stopping the rest, and stops when told', async () => {
    const foreign = claudeForeign(store(), async () => DESKTOP);
    const heard: [string, boolean][] = [];
    await foreign.readMany(['c-bakery', 'c-missing', 'c-garden'], async (id, read) => (heard.push([id, 'actions' in read]), true));
    expect(heard).toEqual([['c-bakery', true], ['c-missing', false], ['c-garden', true]]);
    const stopped: string[] = [];
    await foreign.readMany(['c-bakery', 'c-garden'], async (id) => (stopped.push(id), false));
    expect(stopped).toEqual(['c-bakery']);
  });

  it('says why when the SDK cannot list', async () => {
    const broken = { ...store(), listSessions: async () => Promise.reject(new Error('disk is gone')) };
    await expect(claudeForeign(broken, async () => DESKTOP).list(OWN)).rejects.toThrow(new Refused("Kestrel could not list Claude Code's sessions on this computer: disk is gone"));
  });

  it('reads a conversation as a live one is drawn: the user’s typed lines supplied, tags and thinking left out, a sub-agent’s own lines not imported', async () => {
    const actions = await claudeForeign(store(), async () => DESKTOP).read('c-bakery');
    expect(actions.at(-1)).toEqual({ type: 'settled' });
    const messages = drawn(actions);
    expect(messages.map((m) => [m.author, m.text])).toEqual([
      ['you', 'Add a price list to the menu page.'],
      ['you', 'Keep the prices in euros.'],
      ['agent', "I'll look at the menu first."],
      ['you', '/review 12'],
      ['you', '!ls'],
      ['agent', 'Added the price list.'],
    ]);
    const tools = messages[2]!.activity ?? [];
    expect(tools.map((a) => [a.id, a.status])).toEqual([
      ['toolu_read', 'done'],
      ['toolu_task', 'done'],
    ]);
    expect(JSON.stringify(messages)).not.toContain('Looking in the notes');
    expect(JSON.stringify(messages)).not.toContain('menu is in menu.md');
    expect(messages.some((m) => m.streaming)).toBe(false);
  });

  it('begins a compacted session with the compaction’s marker, carrying Claude’s summary for the import to keep, then what came after', async () => {
    const extra = [...SESSIONS, { sessionId: 'c-compacted', summary: 'Cakes', cwd: '/work/bakery', lastModified: 1790005000000 }, { sessionId: 'c-tagged', summary: 'Hours', cwd: '/work/bakery', lastModified: 1790006000000 }] as SDKSessionInfo[];
    const foreign = claudeForeign({ ...store(), getSessionInfo: async (id) => extra.find((s) => s.sessionId === id) }, async () => DESKTOP);
    const actions = await foreign.read('c-compacted');
    expect(actions[0]).toEqual({ type: 'card', id: 'compacted-s1', compacted: { agent: 'claude' }, summaryText: 'This session is being continued from a previous conversation that ran out of context.\n\n1. **Prices**: the list is in `menu.md`.\n\n```html\n<ul><li>Bread</li></ul>\n```' });
    expect(drawn(actions).map((m) => [m.author, m.text, Boolean(m.compacted)])).toEqual([
      ['agent', '', true],
      ['you', 'Now add the cakes.', false],
      ['agent', 'Added the cakes.', false],
    ]);
    // A session that was not compacted has no marker.
    expect((await foreign.read('c-bakery')).some((a) => a.type === 'card')).toBe(false);
    // What the user typed around tags that are not theirs, and their paste, are kept; lines from elsewhere are not.
    expect(drawn(await foreign.read('c-tagged')).map((m) => [m.author, m.text])).toEqual([
      ['you', 'Start the opening hours page.'],
      ['you', 'Mon 8-5\nTue 8-5\n\nUse these hours.'],
      ['agent', 'The page lists the hours.'],
    ]);
  });

  it('says so when the session is gone', async () => {
    await expect(claudeForeign(store(), async () => DESKTOP).read('c-missing')).rejects.toThrow('Claude Code no longer has this session on this computer.');
  });
});

describe('Claude Desktop’s session files', () => {
  it('adds a title, starred and archived, each only when there', () => {
    expect(desktopMetaOf({ cliSessionId: 'x', title: ' Garden ', isStarred: true, isArchived: false, model: 'm' })).toEqual(['x', { title: 'Garden', starred: true }]);
    expect(desktopMetaOf({ cliSessionId: 'y' })).toEqual(['y', {}]);
    expect(desktopMetaOf({ title: 'no session' })).toBeNull();
    expect(desktopMetaOf(null)).toBeNull();
  });

  it('reads every account’s and organisation’s files, skipping one that does not parse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kestrel-desktop-'));
    mkdirSync(join(dir, 'acct', 'org'), { recursive: true });
    writeFileSync(join(dir, 'acct', 'org', 'local_1.json'), JSON.stringify({ cliSessionId: 'c-1', title: 'One', isArchived: true }));
    writeFileSync(join(dir, 'acct', 'org', 'local_2.json'), '{ not json');
    writeFileSync(join(dir, 'acct', 'org', 'other.json'), JSON.stringify({ cliSessionId: 'c-3' }));
    expect([...(await readDesktopIndex(dir))]).toEqual([['c-1', { title: 'One', archived: true }]]);
    expect((await readDesktopIndex(join(dir, 'missing'))).size).toBe(0);
  });

  it('is found where Electron keeps the app’s data on each platform', () => {
    expect(desktopSessionsDir('mac', '/Users/me', {})).toBe('/Users/me/Library/Application Support/Claude/claude-code-sessions');
    expect(desktopSessionsDir('linux', '/Users/me', {})).toBe('/Users/me/.config/Claude/claude-code-sessions');
    expect(desktopSessionsDir('windows', '/Users/me', { APPDATA: '/appdata' })).toBe(join('/appdata', 'Claude', 'claude-code-sessions'));
  });
});
