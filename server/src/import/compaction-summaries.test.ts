// A compacted conversation, imported (import/compaction-summaries.ts): the summary kept as a Markdown file of
// the session, the marker at the top of the conversation opening it, at import and, once, for a session
// imported before there were markers. Made-up sessions and summaries; files in a throwaway folder.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentAdapter, AgentForeign } from '@kestrel/agent-contract';
import { AttachmentStore } from '../attachments/store.ts';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { memoryPersistence } from '../persistence/memory.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { compactedLine } from '@kestrel/agent-host/shared/imported-sessions';
import type { TranscriptAction } from '../transcript.ts';
import { Workspace } from '../workspace.ts';
import { CompactionMarkers, keepSummaries, withSummaryFiles } from './compaction-summaries.ts';
import { Imports, importedMessages } from './imports.ts';

const DAY = 86_400_000;
const SUMMARY = '1. **Prices** in `menu.md`.\n\n```html\n<ul><li>Bread</li></ul>\n```';
const SESSION = '0c0c0c0c-1111-4222-8333-444444444444';

const compacted = (summaryText = SUMMARY): TranscriptAction[] => [
  { type: 'card', id: 'compacted-s1', compacted: { agent: 'claude' }, summaryText },
  { type: 'user', id: 'u10', text: 'Now add the cakes.' },
  { type: 'message', id: 'a10', text: 'Added the cakes.', delta: '', done: true },
  { type: 'settled' },
];

const store = () => new AttachmentStore(mkdtempSync(join(tmpdir(), 'kestrel-summaries-')));

describe('a compaction’s summary, kept as a file of the session', () => {
  it('is a Markdown file titled by the session, opened by the marker, and never in the stored conversation', () => {
    const attachments = store();
    const kept = keepSummaries(compacted(), SESSION, 'Price list', attachments);
    const file = kept.files.get('compacted-s1')!;
    expect(file).toMatchObject({ name: 'Summary before compaction_ Price list.md', mediaType: 'text/markdown' });
    const stored = attachments.file(SESSION, file.id)!;
    expect(readFileSync(stored.path, 'utf8')).toBe(`# Summary before compaction: Price list\n\n${SUMMARY}\n`);
    const marker = kept.actions[0]!;
    expect(marker).toEqual({ type: 'card', id: 'compacted-s1', compacted: { agent: 'claude', summary: { path: stored.path, name: file.name, bytes: file.size } } });
    const messages = withSummaryFiles(importedMessages(kept.actions, { origin: 'Claude Code', importedAt: 0, startedAt: 0 }), kept.files);
    expect(messages[0]).toMatchObject({ id: 'compacted-s1', compacted: { agent: 'claude' }, attachments: [file] });
    expect(JSON.stringify(messages)).not.toContain('Prices');
    expect(messages.map((m) => m.author)).toEqual(['agent', 'you', 'agent', 'agent']);
    expect(messages.at(-1)!.imported).toBeDefined();
  });

  it('with nowhere to keep it, the marker stays and opens nothing', () => {
    const kept = keepSummaries(compacted(), SESSION, 'Price list', undefined);
    expect(kept.actions[0]).toEqual({ type: 'card', id: 'compacted-s1', compacted: { agent: 'claude' } });
    expect(kept.files.size).toBe(0);
  });

  it('says what happened in one line naming the agent', () => {
    expect(compactedLine('Claude')).toBe('Claude compacted this conversation here. The earlier messages were not brought in.');
  });
});

/** A made-up Claude store with one session, read as `actions`; `gone` when the source is no longer there. */
function claudeStore(actions: () => TranscriptAction[], opts: { gone?: boolean; fails?: boolean } = {}) {
  const reads = { n: 0 };
  const foreign: AgentForeign = {
    list: async () => [],
    read: async () => {
      reads.n++;
      if (opts.fails) throw new Refused('Kestrel could not read this Claude Code session: EIO');
      return actions();
    },
    has: async () => !opts.gone,
    readMany: async () => undefined,
  };
  return { adapters: { claude: { foreign } as unknown as AgentAdapter }, reads };
}

/** A session imported before markers existed: its stored conversation begins after the compaction. */
async function importedBefore(opts: Parameters<typeof claudeStore>[1] = {}, actions = compacted) {
  const workspace = new Workspace(memoryPersistence(), () => 500 * DAY);
  const attachments = store();
  const stored: ChatMessage[] = [{ id: 'u10', author: 'you', time: '', text: 'Now add the cakes.' }, { id: 'a10', author: 'agent', time: '', text: 'Added the cakes.' }];
  const session = (await workspace.addImported({ agent: 'claude', title: 'Price list', startedIn: null, startedFolderId: null, createdAt: DAY, lastActivityAt: 2 * DAY, importedFrom: { origin: 'Claude Desktop', id: 'c-1', at: 400 * DAY, importId: 'imp-1' }, archived: false, detail: { messages: stored, files: [], agentOutput: '', kestrelTools: 'unknown' } }))!;
  const source = claudeStore(actions, opts);
  const markers = new CompactionMarkers({ workspace, adapters: source.adapters, attachments, now: () => 501 * DAY });
  const read = async () => ({ session: (await workspace.state()).sessions.find((s) => s.id === session.id)!, messages: (await workspace.storedDetail(session.id))!.messages });
  return { workspace, attachments, session, markers, source, read };
}

describe('the marker for a session imported before there were markers', () => {
  it('is added once, at the top, with the summary’s file, and remembered on the session', async () => {
    const d = await importedBefore();
    expect(CompactionMarkers.wanted(d.session)).toBe(true);
    await Promise.all([d.markers.check(d.session.id), d.markers.check(d.session.id)]);
    const { session, messages } = await d.read();
    expect(messages.map((m) => m.id)).toEqual(['compacted-s1', 'u10', 'a10']);
    const file = messages[0]!.attachments![0]!;
    expect(readFileSync(d.attachments.file(d.session.id, file.id)!.path, 'utf8')).toBe(`# Summary before compaction: Price list\n\n${SUMMARY}\n`);
    expect(messages[0]!.compacted!.summary!.path).toBe(d.attachments.file(d.session.id, file.id)!.path);
    expect(session.importedFrom!.compactionChecked).toBe(501 * DAY);
    expect(CompactionMarkers.wanted(session)).toBe(false);
    // Asked again (another window opens it): nothing more is read or written.
    await d.markers.check(d.session.id);
    expect(d.source.reads.n).toBe(1);
  });

  it('adds none, and remembers, when the source was not compacted or is gone', async () => {
    const plain = await importedBefore({}, () => compacted().slice(1));
    await plain.markers.check(plain.session.id);
    expect((await plain.read()).messages.map((m) => m.id)).toEqual(['u10', 'a10']);
    expect((await plain.read()).session.importedFrom!.compactionChecked).toBe(501 * DAY);
    const gone = await importedBefore({ gone: true });
    await gone.markers.check(gone.session.id);
    expect(gone.source.reads.n).toBe(0);
    expect((await gone.read()).session.importedFrom!.compactionChecked).toBe(501 * DAY);
  });

  it('adds none when the source was compacted again since: that summary is not of where this conversation begins', async () => {
    const later = await importedBefore({}, () => [{ type: 'card', id: 'compacted-s9', compacted: { agent: 'claude' }, summaryText: 'Later.' }, { type: 'user', id: 'u99', text: 'Something new.' }, { type: 'settled' }]);
    await later.markers.check(later.session.id);
    const { session, messages } = await later.read();
    expect(messages.map((m) => m.id)).toEqual(['u10', 'a10']);
    expect(session.importedFrom!.compactionChecked).toBe(501 * DAY);
    expect(existsSync(later.attachments.sessionDir(later.session.id))).toBe(false);
  });

  it('asks again next time when the source could not be read, and never throws', async () => {
    const d = await importedBefore({ fails: true });
    await expect(d.markers.check(d.session.id)).resolves.toBeUndefined();
    expect((await d.read()).session.importedFrom!.compactionChecked).toBeUndefined();
  });

  it('is not looked for in a claude.ai chat, a Codex or OpenCode session, or one already looked at', () => {
    const from = { origin: 'Claude Code' as const, id: 'x', at: 0, importId: 'i' };
    expect(CompactionMarkers.wanted({ agent: 'claude', importedFrom: from })).toBe(true);
    expect(CompactionMarkers.wanted({ agent: 'claude', importedFrom: { ...from, origin: 'Claude' } })).toBe(false);
    expect(CompactionMarkers.wanted({ agent: 'codex', importedFrom: { ...from, origin: 'Codex' } })).toBe(false);
    expect(CompactionMarkers.wanted({ agent: 'opencode', importedFrom: { ...from, origin: 'OpenCode' } })).toBe(false);
    expect(CompactionMarkers.wanted({ agent: 'claude', importedFrom: { ...from, compactionChecked: 1 } })).toBe(false);
    expect(CompactionMarkers.wanted({ agent: 'claude' })).toBe(false);
  });
});

describe('an import of a compacted session', () => {
  it('begins its conversation with the marker and the summary’s file, and marks it looked at', async () => {
    const workspace = new Workspace(memoryPersistence(), () => 500 * DAY);
    const attachments = store();
    const source = claudeStore(compacted);
    const foreign = source.adapters.claude.foreign!;
    const listed = { id: 'c-1', title: 'Price list', folder: null, createdAt: DAY, updatedAt: 2 * DAY, origin: 'Claude Code' as const };
    foreign.list = async () => [listed];
    foreign.readMany = async (ids, each) => void (await each(ids[0]!, { actions: compacted() }));
    const imports = new Imports({ workspace, adapters: source.adapters, attachments, dataDirs: [], now: () => 500 * DAY, facts: async (path) => ({ path, exists: false, root: null, repository: null }) });
    await imports.found();
    const run = await imports.settled(imports.start([{ agent: 'claude', id: 'c-1' }]).id);
    const id = run.sessionIds[0]!;
    const messages = (await workspace.storedDetail(id))!.messages;
    expect(messages.map((m) => m.id)).toEqual(['compacted-s1', 'u10', 'a10', 'imported']);
    expect(readFileSync(messages[0]!.compacted!.summary!.path, 'utf8')).toContain('# Summary before compaction: Price list');
    const session = (await workspace.state()).sessions.find((s) => s.id === id)!;
    expect(session.importedFrom!.compactionChecked).toBe(500 * DAY);
    // Undo takes the file with the session.
    await imports.undo(run.id);
    expect(existsSync(attachments.sessionDir(id))).toBe(false);
  });
});
