// What the Import page sends to import a selection (shared/import-runs.ts), checked: only what names each
// session, its agent and the source's id.
import { describe, expect, it } from 'vitest';
import { importDone, IMPORT_MAX, parseSessionRefs, refsBody, UNKNOWN_SHAPE } from './import-runs.ts';

describe('a selection to import', () => {
  it('is the ids by agent, each once, and nothing else of the listing', () => {
    const body = refsBody([{ agent: 'codex', id: 'thread-1' }, { agent: 'claude', id: 'k1' }, { agent: 'codex', id: 'thread-2' }]);
    expect(body).toEqual({ codex: ['thread-1', 'thread-2'], claude: ['k1'] });
    expect(parseSessionRefs({ ...body, codex: ['thread-1', 'thread-2', 'thread-1'] })).toEqual({
      refs: [{ agent: 'codex', id: 'thread-1' }, { agent: 'codex', id: 'thread-2' }, { agent: 'claude', id: 'k1' }],
    });
    expect(parseSessionRefs(undefined)).toEqual({ refs: [] });
  });

  it('refuses too many, and anything that is not an agent’s ids', () => {
    expect(parseSessionRefs({ codex: Array.from({ length: IMPORT_MAX + 1 }, (_, i) => `t${i}`) })).toEqual({ reason: expect.stringMatching(/At most/) });
    for (const bad of [{ codex: [''] }, { codex: [3] }, { codex: ['x'.repeat(201)] }]) expect(parseSessionRefs(bad)).toEqual({ reason: expect.stringMatching(/not one Kestrel listed/) });
    // A body in another shape (an older window sends the listing back as a list) says so: it is never read as nothing chosen.
    for (const bad of [[{ agent: 'codex', id: 'x' }], { gpt: ['x'] }, { codex: 'x' }, null, 'x']) expect(parseSessionRefs(bad)).toEqual({ reason: UNKNOWN_SHAPE });
  });

  it('counts what is done: brought in, in already, failed, and Claude Projects', () => {
    expect(importDone({ imported: 3, skipped: 2, failed: [{ agent: 'claude', origin: 'Claude Code', id: 'a', title: 'A', reason: 'gone', at: 0 }] })).toBe(6);
    expect(importDone({ imported: 1, skipped: 0, failed: [], projects: [{ projectId: 'p', name: 'Cafe', made: true, notAdded: [] }] })).toBe(2);
  });
});
