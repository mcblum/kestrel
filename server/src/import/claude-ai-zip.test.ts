import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EXPORT_LIMITS, readClaudeExport } from './claude-ai-zip.ts';
import { exportZips, fixtureEntries, zipOf } from './zip-fixture.ts';

let dir = '';
const fresh = () => (dir = mkdtempSync(join(tmpdir(), 'kestrel-claude-ai-')));
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

describe('readClaudeExport', () => {
  it('reads the two zips picked: every chat and Project, the starter project included (it is left out when offered)', async () => {
    const zips = exportZips(fresh());
    const read = await readClaudeExport([zips.conversations, zips.projects]);
    expect(read.refused).toEqual([]);
    expect(read.files).toEqual([zips.conversations, zips.projects]);
    expect(read.chats.map((c) => c.title)).toEqual(['Cafe menu', 'Cafe name']);
    expect(read.chats[0]!.messages).toHaveLength(6);
    expect(read.projects.map((p) => [p.name, p.starter]).sort()).toEqual([['Cafe', false], ['Empty', false], ['How to use Claude', true]]);
    const cafe = read.projects.find((p) => p.name === 'Cafe')!;
    expect(cafe.instructions).toBe('Answer briefly. Prices are in euros.');
    expect(cafe.docs).toEqual([{ name: 'suppliers.md', content: 'Bread: the bakery next door.', createdAt: Date.parse('2026-05-01T10:00:00Z') }]);
  });

  it('reads the folder they are in, and only the export’s two kinds there; a category in several parts is read as one', async () => {
    const zips = exportZips(fresh());
    const more = JSON.parse(fixtureEntries().conversations) as { uuid: string; name: string }[];
    writeFileSync(join(dir, 'conversations-001.zip'), zipOf({ 'conversations.json': JSON.stringify([{ ...more[1], uuid: 'cccccccc-0000-4000-8000-000000000009', name: 'Cafe hours' }, more[0]]) }));
    writeFileSync(join(dir, 'memories-000.zip'), zipOf({ 'memories.json': '[]' }));
    writeFileSync(join(dir, 'notes.txt'), 'not an export');
    const read = await readClaudeExport([dir]);
    expect(read.refused).toEqual([]);
    expect(read.files).toEqual([zips.conversations, join(dir, 'conversations-001.zip'), zips.projects]);
    // The chat in both parts is taken once.
    expect(read.chats.map((c) => c.title)).toEqual(['Cafe menu', 'Cafe name', 'Cafe hours']);
  });

  it('refuses a zip that is not one of these, saying what was expected, and still reads the rest', async () => {
    const zips = exportZips(fresh());
    const other = join(dir, 'frames-000.zip');
    writeFileSync(other, zipOf({ 'artifacts/a/artifact.json': '{}' }));
    const read = await readClaudeExport([other, zips.projects]);
    expect(read.refused).toEqual([{ file: other, reason: expect.stringMatching(/^frames-000\.zip is not the conversations or projects zip of a claude\.ai export\. Pick the export's conversations-000\.zip/) }]);
    expect(read.projects).toHaveLength(3);
  });

  it('refuses a file that is not a zip, and a folder with no export in it', async () => {
    fresh();
    const text = join(dir, 'conversations-000.zip');
    writeFileSync(text, 'this is not a zip');
    const empty = mkdtempSync(join(dir, 'empty-'));
    const read = await readClaudeExport([text, empty]);
    expect(read.refused.map((r) => r.reason)).toEqual([expect.stringMatching(/has no conversations or projects zip/), expect.stringMatching(/^conversations-000\.zip (is not a zip file|could not be read)/)]);
  });

  it('refuses broken JSON', async () => {
    fresh();
    const zip = join(dir, 'conversations-000.zip');
    writeFileSync(zip, zipOf({ 'conversations.json': '[{"uuid": ' }));
    const read = await readClaudeExport([zip]);
    expect(read.refused).toEqual([{ file: zip, reason: 'conversations-000.zip could not be read: conversations.json in it is not valid JSON.' }]);
  });

  it('refuses an entry past its limit, by its header and by what it really holds', async () => {
    fresh();
    const zip = join(dir, 'conversations-000.zip');
    const body = JSON.stringify(Array.from({ length: 50 }, () => ({ uuid: 'x', padding: 'y'.repeat(100) })));
    writeFileSync(zip, zipOf({ 'conversations.json': body }));
    const small = { ...EXPORT_LIMITS, conversationsBytes: 1024 };
    const read = await readClaudeExport([zip], small);
    expect(read.refused[0]!.reason).toMatch(/conversations\.json is 0 MB; Kestrel reads at most 0 MB of it\./);
    // A header that says it is small is not believed.
    writeFileSync(zip, zipOf({ 'conversations.json': body }, { entry: 'conversations.json', size: 10 }));
    const lied = await readClaudeExport([zip], small);
    expect(lied.refused[0]!.reason).toMatch(/could not be read/);
    expect(lied.chats).toEqual([]);
  });

  it('refuses a zip whose entries together are past what Kestrel reads of one zip, each within its own limit', async () => {
    fresh();
    const zip = join(dir, 'projects-000.zip');
    const { projects } = fixtureEntries();
    writeFileSync(zip, zipOf(projects));
    const sizes = Object.values(projects).map((p) => Buffer.byteLength(p));
    const read = await readClaudeExport([zip], { ...EXPORT_LIMITS, zipBytes: Math.max(...sizes) + 1 });
    expect(read.refused[0]!.reason).toMatch(/at most/);
    expect(read.projects).toEqual([]);
  });

  it('lists a chat that cannot be read as refused, with its title, and reads the others', async () => {
    const zips = exportZips(fresh(), (chats) => [...chats, { uuid: 'cccccccc-0000-4000-8000-00000000000b', name: 'Broken', created_at: 'never', chat_messages: [] }, 'not a chat']);
    const read = await readClaudeExport([zips.conversations]);
    expect(read.chats).toHaveLength(2);
    expect(read.refused).toEqual([
      { file: zips.conversations, reason: 'The chat cccccccc-0000-4000-8000-00000000000b has no time it was made.', chat: { id: 'cccccccc-0000-4000-8000-00000000000b', title: 'Broken' } },
      { file: zips.conversations, reason: 'A chat in conversations.json is not an object.', chat: { id: '', title: '' } },
    ]);
  });

  it('refuses a conversations.json that is not a list', async () => {
    fresh();
    const zip = join(dir, 'conversations-000.zip');
    writeFileSync(zip, zipOf({ 'conversations.json': '{"chats": []}' }));
    expect((await readClaudeExport([zip])).refused[0]!.reason).toBe('conversations-000.zip: conversations.json is not a list of chats.');
  });
});
