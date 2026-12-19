import { describe, expect, it } from 'vitest';
import { PHONE_ARTIFACTS_MAX, phoneArtifactsOf, phoneArtifactView, type PhoneArtifactFacts } from './phone-artifacts.ts';
import type { ArtifactRecord, ArtifactVersion } from '@kestrel/agent-contract/shared/artifacts';
import { ATTACHMENT_MAX_FILE_BYTES } from '@kestrel/agent-contract/shared/attachments';

const v = (id: string, at: number, over: Partial<ArtifactVersion> = {}): ArtifactVersion => ({ id, at, size: 120, mediaType: 'text/markdown', sha256: 'ab'.repeat(32), chunks: 1, by: { kind: 'session', session: 's1', agent: 'Claude', title: 'Weekly report' }, ...over });
const record = (id: string, name: string, versions: ArtifactVersion[], over: Partial<ArtifactRecord> = {}): ArtifactRecord => ({ v: 1, id, scope: { kind: 'project', project: 'account|example.com/acme/app' }, createdAt: versions[0]?.at ?? 1, fields: { name: [1, name] }, versions, dropped: [], ...over });
const facts = (r: ArtifactRecord, over: Partial<PhoneArtifactFacts> = {}): PhoneArtifactFacts => ({ record: r, scope: 'App', keptOff: false, onConnect: () => true, ...over });

describe('phoneArtifactsOf', () => {
  it('lists the version in use with its words and the ids a phone opens it by, never bytes or a key', () => {
    const r = record('a1', 'reports/week-51.md', [v('v1', 10), v('v2', 20, { size: 300 })], { fields: { name: [1, 'reports/week-51.md'], description: [2, 'The weekly report'] } });
    const [row] = phoneArtifactsOf([facts(r)], true);
    expect(row).toEqual({
      id: 'a1', name: 'reports/week-51.md', kind: 'markdown', mediaType: 'text/markdown', versionId: 'v2', version: 2, versions: 2, size: 300,
      by: 'Weekly report (Claude)', at: 20, scope: 'App', description: 'The weekly report', opens: 'markdown', onConnect: true,
    });
    expect(JSON.stringify(row)).not.toMatch(/sha256|key|ab{4}/);
  });

  it('leaves out what is kept off, removed, has no version, or is a factory\'s while Factories is off', () => {
    const shown = record('a1', 'a.md', [v('v1', 1)]);
    const off = record('a2', 'b.md', [v('v2', 1)]);
    const removed = record('a3', 'c.md', [v('v3', 1)], { fields: { name: [1, 'c.md'], removed: [5, 5] } });
    const empty = record('a4', 'd.md', [v('v4', 1)], { dropped: ['v4'] });
    const factory = record('a5', 'triage.sh', [v('v5', 1, { mediaType: 'text/x-shellscript' })], { scope: { kind: 'factory', factory: 'f1' } });
    const all = [facts(shown), facts(off, { keptOff: true }), facts(removed), facts(empty), facts(factory)];
    expect(phoneArtifactsOf(all, false).map((r) => r.id)).toEqual(['a1']);
    expect(phoneArtifactsOf(all, true).map((r) => r.id).sort()).toEqual(['a1', 'a5']);
  });

  it('withholds a row whole when any of its words has a key shape', () => {
    const key = 'sk-ant-api03-' + 'A'.repeat(40);
    const named = record('a1', `notes-${key}.md`, [v('v1', 1)]);
    const described = record('a2', 'ok.md', [v('v2', 1)], { fields: { name: [1, 'ok.md'], description: [1, `token ${key}`] } });
    const made = record('a3', 'fine.md', [v('v3', 1, { by: { kind: 'session', session: 's', agent: 'Codex', title: key } })]);
    const clean = record('a4', 'clean.md', [v('v4', 1)]);
    expect(phoneArtifactsOf([facts(named), facts(described), facts(made), facts(clean)], true).map((r) => r.id)).toEqual(['a4']);
  });

  it('says whether the version in use is on Kestrel Connect, and a held version waiting for approval', () => {
    const r = record('a1', 'smoke.sh', [v('v1', 1, { mediaType: 'text/x-shellscript', by: { kind: 'user' } }), v('v2', 2, { mediaType: 'text/x-shellscript' })], {
      scope: { kind: 'factory', factory: 'f1' }, fields: { name: [1, 'smoke.sh'], runnable: [1, true], current: [2, 'v1'] },
    });
    const [row] = phoneArtifactsOf([facts(r, { onConnect: (id) => id === 'v2' })], true);
    expect(row).toMatchObject({ versionId: 'v1', version: 1, onConnect: false, awaiting: 2, opens: 'text', by: 'You' });
  });

  it('opens only what a phone draws today, under one attachment\'s size', () => {
    expect(phoneArtifactView('markdown', 10)).toBe('markdown');
    expect(phoneArtifactView('image', 10)).toBe('image');
    expect(phoneArtifactView('pdf', 10)).toBe('pdf');
    expect(phoneArtifactView('code', 10)).toBe('text');
    expect(phoneArtifactView('svg', 10)).toBeNull();
    expect(phoneArtifactView('html', 10)).toBeNull();
    expect(phoneArtifactView('file', 10)).toBeNull();
    expect(phoneArtifactView('pdf', ATTACHMENT_MAX_FILE_BYTES + 1)).toBeNull();
  });

  it('is bounded, the most recently changed first', () => {
    const many = Array.from({ length: PHONE_ARTIFACTS_MAX + 20 }, (_, i) => facts(record(`a${i}`, `n${i}.md`, [v(`v${i}`, i + 1)])));
    const rows = phoneArtifactsOf(many, true);
    expect(rows).toHaveLength(PHONE_ARTIFACTS_MAX);
    expect(rows[0]!.id).toBe(`a${PHONE_ARTIFACTS_MAX + 19}`);
  });
});
