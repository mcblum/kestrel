// A long selection split into parts that each fit under the request cap (shared/import-parts.ts).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parsePaths, PATHS_BYTES_MAX } from '@kestrel/agent-contract/shared/claude-ai-export';
import { inParts, PART_BUDGET, parsePart } from './import-parts.ts';
import type { SessionRef } from './import-runs.ts';

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const refs = (n: number, agent: SessionRef['agent'] = 'claude'): SessionRef[] => Array.from({ length: n }, () => ({ agent, id: randomUUID() }));

describe('a selection in parts', () => {
  it('is one part when it fits, and an empty one when there is nothing', () => {
    expect(inParts({})).toEqual([{}]);
    const one = refs(3);
    expect(inParts({ sessions: one })).toEqual([{ sessions: { claude: one.map((r) => r.id) } }]);
  });

  it('splits by size, every part under the budget, every item once and in order', () => {
    const sessions = [...refs(2000, 'claude'), ...refs(1500, 'codex'), ...refs(1500, 'opencode')];
    const chats = Array.from({ length: 3000 }, () => randomUUID());
    const parts = inParts({ sessions, chats });
    expect(parts.length).toBeGreaterThan(5);
    for (const p of parts) expect(bytes(p)).toBeLessThanOrEqual(PART_BUDGET);
    const back = parts.flatMap((p) => Object.entries(p.sessions ?? {}).flatMap(([agent, ids]) => ids.map((id) => ({ agent, id }))));
    expect(new Set(back.map((r) => `${r.agent}:${r.id}`))).toEqual(new Set(sessions.map((r) => `${r.agent}:${r.id}`)));
    expect(parts.flatMap((p) => p.chats ?? [])).toEqual(chats);
  });

  it('counts bytes, not characters, so ids in other scripts still fit', () => {
    const ids = Array.from({ length: 2000 }, (_, i) => `会話-${i}-${'é'.repeat(40)}`);
    for (const p of inParts({ sessionIds: ids })) expect(bytes(p)).toBeLessThanOrEqual(PART_BUDGET);
  });

  it('keeps the largest last request under the 64 KB cap: a full part, the longest paths allowed, and a part id', () => {
    const chats = Array.from({ length: 5000 }, () => randomUUID());
    const full = inParts({ chats })[0]!;
    // Paths in a script of three bytes a character, as long as parsePaths lets through.
    const paths: string[] = [];
    while (bytes([...paths, `/書類/${'書'.repeat(200)}.zip`]) <= PATHS_BYTES_MAX) paths.push(`/書類/${'書'.repeat(200)}.zip`);
    expect('paths' in parsePaths(paths)).toBe(true);
    expect(parsePaths([...paths, `/書類/${'書'.repeat(200)}.zip`])).toEqual({ reason: expect.stringMatching(/Pick the folder the export is in/) });
    const last = { claude: { paths, chats: full.chats, projects: [] }, part: randomUUID() };
    expect(bytes(last)).toBeLessThan(64 * 1024);
  });

  it('checks a part as the server reads it', () => {
    expect(parsePart({ sessions: { codex: ['a'] }, chats: ['c'], projects: [{ id: 'p', into: null }], sessionIds: ['s'] })).toEqual({
      part: { sessions: [{ agent: 'codex', id: 'a' }], chats: ['c'], projects: [{ id: 'p', into: null }], sessionIds: ['s'] },
    });
    expect(parsePart({})).toEqual({ part: { sessions: [], chats: [], projects: [], sessionIds: [] } });
    for (const bad of [{ chats: [''] }, { projects: [{ id: 'p' }] }, { sessionIds: 'x' }, { sessions: { gpt: ['a'] } }]) expect(parsePart(bad)).toHaveProperty('reason');
  });
});
