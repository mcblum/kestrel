// The rules of an imported session (shared/imported-sessions.ts): drawn under its project from the import, or
// under IMPORTED while it has none and was neither continued nor filed (Matt, 2026-11-29), told apart from sample data by one function, listed newest first, and sent behind live sessions.
import { describe, expect, it } from 'vitest';
import type { ImportedFrom } from '@kestrel/agent-contract/model';
import { awaitsContinuing, continuedForAgent, continuedLines, fileRefusal, importedIds, importedMark, importedSection, importedSidebarRows, inImported, isImported, notContinued, sendOrder, sessionSource, sourceGoneRefusal } from '@kestrel/agent-host/shared/imported-sessions';

const mark = (extra: Partial<ImportedFrom> = {}): ImportedFrom => ({ origin: 'Codex', id: 'src', at: 5, importId: 'imp', ...extra });
const row = (id: string, at: number, extra: object = {}) => ({ id, title: id, createdAt: at, updatedAt: at, lastActivityAt: at, startedIn: null as string | null, ...extra });

describe('an imported session', () => {
  it('is in IMPORTED only while it has no project and was neither continued nor filed (Matt, 2026-11-29)', () => {
    const none = { startedIn: null };
    const shop = { startedIn: 'shop' };
    // No project, untouched: IMPORTED.
    expect(inImported({ ...none, importedFrom: mark() })).toBe(true);
    // Matched to a project at import (by its folder, Add project and import, or Add as a project): under that project from the start.
    expect(inImported({ ...shop, importedFrom: mark() })).toBe(false);
    // Continued, with a project or none.
    expect(inImported({ ...none, importedFrom: mark({ continuedAt: 9 }) })).toBe(false);
    expect(inImported({ ...shop, importedFrom: mark({ continuedAt: 9 }) })).toBe(false);
    // Filed into a project, and filed with no project (the plain SESSIONS list).
    expect(inImported({ ...shop, importedFrom: mark({ filedAt: 9 }) })).toBe(false);
    expect(inImported({ ...none, importedFrom: mark({ filedAt: 9 }) })).toBe(false);
    // Matched at import, then moved by hand to no project: no project, but filed, so SESSIONS, not IMPORTED.
    expect(inImported({ ...none, importedFrom: mark({ filedAt: 12 }) })).toBe(false);
    expect(inImported({ ...none })).toBe(false);
    expect(isImported({ importedFrom: mark({ continuedAt: 9 }) })).toBe(true);
    expect(isImported({})).toBe(false);
  });

  it('is told from sample data by one function, and an agent conversation wins over both', () => {
    expect(sessionSource({ importedFrom: mark() }, undefined)).toBe('imported');
    expect(sessionSource({}, undefined)).toBe('sample');
    expect(sessionSource({ importedFrom: mark({ continuedAt: 9 }) }, 'agent-1')).toBe('agent');
    expect(sessionSource({}, null)).toBe('agent');
    // Not continued is imported whatever its stored conversation holds: the copy's id and continuedAt are written together.
    expect(sessionSource({ importedFrom: mark() }, null)).toBe('imported');
    expect(sessionSource({ importedFrom: mark({ filedAt: 4 }) }, undefined)).toBe('imported');
  });

  it('waits to be carried on until its first message, filed or not', () => {
    expect(awaitsContinuing({ importedFrom: mark() })).toBe(true);
    expect(awaitsContinuing({ importedFrom: mark({ filedAt: 4 }) })).toBe(true);
    expect(awaitsContinuing({ importedFrom: mark({ continuedAt: 4 }) })).toBe(false);
    expect(awaitsContinuing({})).toBe(false);
  });

  it('says where it came from until it is carried on, in a project or not', () => {
    expect(importedMark({ importedFrom: mark({ origin: 'Claude Desktop' }) })).toBe('Imported from Claude Desktop');
    expect(importedMark({ importedFrom: mark({ filedAt: 3 }) })).toBe('Imported from Codex');
    expect(importedMark({ importedFrom: mark({ continuedAt: 3 }) })).toBeNull();
    expect(importedMark({})).toBeNull();
  });

  it('can be filed only while it was imported and not carried on', () => {
    expect(fileRefusal({ title: 'A', importedFrom: mark() })).toBeNull();
    expect(fileRefusal({ title: 'A', importedFrom: mark({ filedAt: 3 }) })).toBeNull();
    expect(fileRefusal({ title: 'A' })).toMatch(/"A" was not imported/);
    expect(fileRefusal({ title: 'A', importedFrom: mark({ continuedAt: 3 }) })).toMatch(/carried on/);
  });
});

describe('the IMPORTED section', () => {
  it('lists the newest five by the recency rule, says how many more, and leaves out every other session', () => {
    const sessions = [...Array.from({ length: 7 }, (_, i) => row(`i${i}`, 100 + i, { importedFrom: mark() })), row('live', 999), row('carried', 998, { importedFrom: mark({ continuedAt: 1 }) }), row('matched', 997, { startedIn: 'shop', importedFrom: mark() })];
    const section = importedSection(sessions);
    expect(section.rows.map((s) => s.id)).toEqual(['i6', 'i5', 'i4', 'i3', 'i2']);
    expect(section.more).toBe(2);
    expect([...importedIds(sessions)].sort()).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'i5', 'i6']);
    expect(importedSection([row('live', 1)])).toEqual({ rows: [], more: 0 });
  });

  it('keeps the open session in sight: alone when the section is folded, and past the first five when it is open', () => {
    const sessions = Array.from({ length: 7 }, (_, i) => row(`i${i}`, 100 + i, { importedFrom: mark() }));
    expect(importedSidebarRows(sessions, 'i0', false)).toEqual({ rows: [sessions[0]], more: 0 });
    expect(importedSidebarRows(sessions, null, false)).toEqual({ rows: [], more: 0 });
    expect(importedSidebarRows(sessions, 'i0', true).rows.map((s) => s.id)).toEqual(['i6', 'i5', 'i4', 'i3', 'i2', 'i0']);
    expect(importedSidebarRows(sessions, 'i0', true).more).toBe(1);
    expect(importedSidebarRows(sessions, 'i6', true)).toEqual(importedSection(sessions));
  });
});

describe('the Import page’s Imported tab', () => {
  it('lists every imported session not carried on, in a project or not, filed or not, newest first', () => {
    const sessions = [row('loose', 10, { importedFrom: mark() }), row('matched', 30, { startedIn: 'shop', importedFrom: mark() }), row('filed', 20, { importedFrom: mark({ filedAt: 2 }) }), row('carried', 40, { importedFrom: mark({ continuedAt: 1 }) }), row('live', 50)];
    expect(notContinued(sessions).map((s) => s.id)).toEqual(['matched', 'filed', 'loose']);
    expect(importedSection(sessions, Infinity).rows.map((s) => s.id)).toEqual(['loose']);
  });
});

describe('the order owed conversations are sent in', () => {
  it('sends every other session first, by recency, then imported ones not carried on newest first, in a project or not', () => {
    const sessions = [row('old-import', 10, { importedFrom: mark() }), row('quiet', 20), row('new-import', 900, { startedIn: 'shop', importedFrom: mark() }), row('working', 5, { state: 'running' }), row('carried', 30, { importedFrom: mark({ continuedAt: 1 }) })];
    expect([...sessions].sort(sendOrder).map((s) => s.id)).toEqual(['working', 'carried', 'quiet', 'new-import', 'old-import']);
  });
});

describe('the lines under the import card when it is carried on', () => {
  const shown = (path: string) => path.replace('/Users/me', '~');
  const at = { oldFolder: '/Users/me/Code/Wren', directory: '/data/worktrees/wren-1', newWorktree: true, uncommittedLeft: false };

  it('say it works in a new worktree, and what was left uncommitted, only where true', () => {
    expect(continuedLines(at, shown)).toEqual(['It now works in a new worktree. The conversation still names ~/Code/Wren.']);
    expect(continuedLines({ ...at, uncommittedLeft: true }, shown)).toEqual(['It now works in a new worktree. The conversation still names ~/Code/Wren.', 'Changes that were not committed in the old folder are still there, not here.']);
    // The plain folder it was had in, or a source that named no folder: nothing to say.
    expect(continuedLines({ ...at, directory: at.oldFolder, newWorktree: false, uncommittedLeft: true }, shown)).toEqual([]);
    expect(continuedLines({ ...at, oldFolder: null, uncommittedLeft: true }, shown)).toEqual([]);
    // Scratch, with no project: no worktree, but what was not committed is still not here.
    expect(continuedLines({ ...at, directory: '/data/scratch', newWorktree: false, uncommittedLeft: true }, shown)).toEqual(['Changes that were not committed in the old folder are still there, not here.']);
  });

  it('tell the agent where it works now only when that is a new worktree', () => {
    expect(continuedForAgent(at)).toBe('This conversation was started outside Kestrel, in /Users/me/Code/Wren. It now works in a new worktree, /data/worktrees/wren-1: read and change files there, not in /Users/me/Code/Wren, which the conversation still names.');
    expect(continuedForAgent({ ...at, newWorktree: false })).toBeNull();
    expect(continuedForAgent({ ...at, oldFolder: null })).toBeNull();
  });

  it('refuse a source that is gone in plain words', () => {
    expect(sourceGoneRefusal('Garden beds', 'Codex Desktop')).toBe('"Garden beds" cannot be carried on: Codex Desktop no longer has its conversation on this computer (it was deleted or cleaned up since the import). What was imported stays here to read.');
  });
});
