// A public link as a field of the artifact's record, and the card it shows (kestrel-artifacts.md, section 15).
import { describe, expect, it } from 'vitest';
import { asLinkCard, isShared, linkAddress, linkCardOf, linkCardText, linkField, linkPageOrigin, linkUntil, liveLink, LINK_WORDS } from '@kestrel/agent-contract/shared/artifact-links';
import { mergeArtifacts, withField, type ArtifactRecord, type ArtifactVersion } from '@kestrel/agent-contract/shared/artifacts';
import { phoneArtifactsOf } from './phone-artifacts.ts';

const version = (id: string, at: number): ArtifactVersion => ({ id, at, size: 3, mediaType: 'text/markdown', sha256: 'ab', chunks: 1, by: { kind: 'user' } });
const record = (fields: ArtifactRecord['fields'] = {}): ArtifactRecord => ({
  v: 1, id: 'art-1', scope: { kind: 'account' }, createdAt: 1, fields: { name: [1, 'reports/2026/week-51.md'], ...fields }, versions: [version('v1', 10), version('v2', 20), version('v3', 30)], dropped: [],
});
const A = { id: 'A'.repeat(22), key: 'k'.repeat(43), until: null };
const B = { id: 'B'.repeat(22), key: 'q'.repeat(43), until: 5_000 };

describe('the link field', () => {
  it('is merged as every field is: the later write wins, and an end is a tombstone', () => {
    const made = withField(record(), 'link', A, 100);
    const replaced = withField(record(), 'link', B, 200);
    expect(linkField(mergeArtifacts(made, replaced))!.id).toBe(B.id);
    expect(linkField(mergeArtifacts(replaced, made))!.id).toBe(B.id);
    const ended = withField(made, 'link', null, 300);
    expect(linkField(mergeArtifacts(replaced, ended))).toBeNull();
    // An end older than the link made later is no end.
    expect(linkField(mergeArtifacts(withField(record(), 'link', null, 50), made))!.id).toBe(A.id);
  });

  it('is live while not ended, not past its end and the artifact not removed', () => {
    const shared = withField(record(), 'link', B, 100);
    expect(isShared(shared, 4_999)).toBe(true);
    expect(isShared(shared, 5_000)).toBe(false);
    expect(liveLink(withField(shared, 'removed', 200, 200), 0)).toBeNull();
    // Removed keeps the field, so a restore brings the same link back.
    expect(linkField(withField(shared, 'removed', 200, 200))!.id).toBe(B.id);
    expect(liveLink(withField(withField(shared, 'removed', 200, 200), 'removed', null, 300), 0)!.id).toBe(B.id);
    expect(linkField(withField(record(), 'link', { id: 'short', key: 'x', until: null }, 1))).toBeNull();
  });

  it('ends after 1, 7 or 30 days, or never', () => {
    expect(linkUntil(null, 0)).toBeNull();
    expect(linkUntil(0, 0)).toBeNull();
    expect(linkUntil(7, 1_000)).toBe(1_000 + 7 * 86_400_000);
    expect(() => linkUntil(2, 0)).toThrow(LINK_WORDS.badDays);
  });

  it('makes an address with the key only after #', () => {
    expect(linkAddress('https://share.example.test/', A.id, A.key)).toBe(`https://share.example.test/a/${A.id}#${A.key}`);
  });

  it('is never in a phone row beyond “shared”', () => {
    const [row] = phoneArtifactsOf([{ record: withField(record(), 'link', A, 100), scope: 'Account', keptOff: false, onConnect: () => true }], true, 0);
    expect(row!.shared).toBe(true);
    expect(JSON.stringify(row)).not.toContain(A.key);
    expect(JSON.stringify(row)).not.toContain(A.id);
    expect(phoneArtifactsOf([{ record: record(), scope: 'Account', keptOff: false, onConnect: () => true }], true, 0)[0]!.shared).toBeUndefined();
  });
});

describe('the link card', () => {
  const pieces = (ids: string[]) => (v: string) => (ids.includes(v) ? { key: `key-${v}`, objects: [`obj-${v}`] } : null);

  it('names only the file, lists the versions on the service, current first, then newest', () => {
    const r = withField(record(), 'current', 'v2', 50);
    const card = linkCardOf(r, pieces(['v1', 'v2', 'v3']));
    expect(card.name).toBe('week-51.md');
    expect(card.current).toBe('v2');
    expect(card.versions.map((v) => [v.n, v.id])).toEqual([[2, 'v2'], [3, 'v3'], [1, 'v1']]);
    expect(card.versions[0]).toEqual({ n: 2, id: 'v2', artifact: 'art-1', at: 20, size: 3, mediaType: 'text/markdown', sha256: 'ab', chunks: 1, key: 'key-v2', objects: ['obj-v2'] });
    expect(asLinkCard(JSON.parse(linkCardText(card)))).toEqual(card);
  });

  it('leaves off what is not on the service and what was dropped, and shows the newest there when the current is not', () => {
    const r = { ...record(), dropped: ['v1'] };
    const card = linkCardOf(r, pieces(['v1', 'v2']));
    expect(card.versions.map((v) => v.id)).toEqual(['v2']);
    expect(card.current).toBe('v2');
    expect(linkCardOf(r, pieces([])).current).toBeNull();
  });

  it('is the same text for the same artifact, so its revision agrees on every computer', () => {
    expect(linkCardText(linkCardOf(record(), pieces(['v1', 'v2', 'v3'])))).toBe(linkCardText(linkCardOf(mergeArtifacts(record(), record()), pieces(['v3', 'v2', 'v1']))));
  });
});

describe('where the public pages are', () => {
  it('is the service\'s advertised origin, and off (null) when it advertises none or has no links at all, never another origin', () => {
    expect(linkPageOrigin({ links: { publicOrigin: 'https://share.example.test' } })).toBe('https://share.example.test');
    expect(linkPageOrigin({ links: { publicOrigin: null } })).toBeNull();
    expect(linkPageOrigin({})).toBeNull();
  });
});
