import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kestrel/agent-contract/model';
import { cursorOf, filedText, firstTyped, heldText, IMPORTED_FIRST_LINE_MAX, IMPORTED_PAGE, IMPORTED_READ_DEFAULT, IMPORTED_READ_MAX, IMPORTED_READ_MIN, importedPage, parseCursor, readBudget, readingOf, unfiledText, withHeld } from '@kestrel/agent-host/shared/imported-sorting';

const DAY = 86_400_000;
type Row = Parameters<typeof importedPage>[0][number];
const row = (n: number, extra: Partial<Row> = {}): Row => ({
  id: `s${String(n).padStart(3, '0')}`,
  title: `Session ${n}`,
  createdAt: n * DAY,
  updatedAt: n * DAY,
  lastActivityAt: n * DAY,
  startedIn: null,
  importedFrom: { origin: 'Claude Code', folder: `/code/app${n % 3}`, branch: n % 2 ? 'main' : 'feature' },
  ...extra,
});
const say = (author: 'you' | 'agent', text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ author, time: '', text, ...extra });

describe('imported_list pages', () => {
  const many = Array.from({ length: 60 }, (_, i) => row(i + 1));

  it('lists only the sessions under IMPORTED (no project, neither continued nor filed), newest first, a bounded page at a time, and the cursor walks the rest', () => {
    const all = [...many, row(100, { importedFrom: { origin: 'Codex', continuedAt: 1 } }), row(101, { importedFrom: { origin: 'Codex', filedAt: 1 } }), { ...row(102), importedFrom: undefined }, row(103, { startedIn: 'wren' })];
    const first = importedPage(all, {}, null);
    expect(first.rows).toHaveLength(IMPORTED_PAGE);
    expect(first.total).toBe(60);
    expect(first.rows[0]!.id).toBe('s060');
    const second = importedPage(all, {}, parseCursor(first.next!));
    const third = importedPage(all, {}, parseCursor(second.next!));
    expect(third.next).toBeNull();
    expect([...first.rows, ...second.rows, ...third.rows].map((r) => r.id)).toEqual(many.map((r) => r.id).reverse());
  });

  it('is not thrown off by sessions filed between pages', () => {
    const first = importedPage(many, {}, null);
    const filed = new Set(first.rows.slice(0, 10).map((r) => r.id));
    const after = many.map((r) => (filed.has(r.id) ? { ...r, importedFrom: { ...r.importedFrom!, filedAt: 1 } } : r));
    expect(importedPage(after, {}, parseCursor(first.next!)).rows[0]!.id).toBe('s035');
  });

  it('lists by default what IMPORTED holds, the sessions with no project; a project filter lists that project’s, not carried on yet (Matt, 2026-11-29)', () => {
    const rows = [row(1, { startedIn: 'wren' }), row(2), row(3, { startedIn: 'wren', importedFrom: { origin: 'Codex', filedAt: 1 } }), row(4, { startedIn: 'wren', importedFrom: { origin: 'Codex', continuedAt: 1 } }), row(5, { importedFrom: { origin: 'Codex', filedAt: 1 } })];
    expect(importedPage(rows, {}, null).rows.map((r) => r.id)).toEqual(['s002']);
    expect(importedPage(rows, { noProject: true }, null).rows.map((r) => r.id)).toEqual(['s002']);
    // Matched at import or filed there, not continued; the continued one is an ordinary session.
    expect(importedPage(rows, { projectId: 'wren' }, null).rows.map((r) => r.id)).toEqual(['s003', 's001']);
  });

  it('filters by no project, a project, origin and words, all of them at once', () => {
    const rows = [row(1, { startedIn: 'wren' }), row(2), row(3, { importedFrom: { origin: 'Codex', folder: '/code/cafe-menu' } }), row(4, { title: 'Apple sign in', startedIn: 'wren' })];
    expect(importedPage(rows, { noProject: true }, null).rows.map((r) => r.id)).toEqual(['s003', 's002']);
    expect(importedPage(rows, {}, null).rows.map((r) => r.id)).toEqual(['s003', 's002']);
    expect(importedPage(rows, { projectId: 'wren' }, null).rows.map((r) => r.id)).toEqual(['s004', 's001']);
    expect(importedPage(rows, { origin: 'codex' }, null).rows.map((r) => r.id)).toEqual(['s003']);
    expect(importedPage(rows, { words: 'CAFE menu' }, null).rows.map((r) => r.id)).toEqual(['s003']);
    expect(importedPage(rows, { words: 'apple sign', projectId: 'wren' }, null).rows.map((r) => r.id)).toEqual(['s004']);
    expect(importedPage(rows, { words: 'apple', noProject: true }, null).total).toBe(0);
  });

  it('reads back only cursors it made', () => {
    expect(parseCursor(cursorOf(row(7)))).toEqual({ working: false, at: 7 * DAY, createdAt: 7 * DAY, id: 's007' });
    expect(parseCursor('page 2')).toBeNull();
  });

  it('carries the first line the user typed, clipped, and none when they typed nothing', () => {
    expect(firstTyped([say('agent', 'hello'), say('you', '\n  Fix the login\nand more'), say('you', 'later')])).toBe('Fix the login');
    expect(firstTyped([say('you', 'x'.repeat(500))])!.length).toBe(IMPORTED_FIRST_LINE_MAX);
    expect(firstTyped([say('you', 'oops', { notice: 'error' }), say('agent', 'hi')])).toBeNull();
  });
});

describe('imported_read', () => {
  it('reads who said what in order, skipping cards and notices', () => {
    const r = readingOf([say('you', 'Make the menu'), say('agent', 'Done', { activity: [] }), say('agent', 'failed', { notice: 'error' }), say('agent', '', {}), say('you', 'Thanks')], 1000, 'Codex');
    expect(r.text).toBe('User: Make the menu\n\nCodex: Done\n\nUser: Thanks');
    expect(r).toMatchObject({ messages: 3, left: 0 });
  });

  it('keeps the start and the end of a long one within the budget, and names how many were left out', () => {
    const long = Array.from({ length: 200 }, (_, i) => say(i % 2 ? 'agent' : 'you', `message ${i} ${'words '.repeat(40)}`));
    const r = readingOf(long, 4000, 'Claude Code');
    expect(r.text.length).toBeLessThanOrEqual(4000 + 100);
    expect(r.text.startsWith('User: message 0 ')).toBe(true);
    expect(r.text).toContain('message 199');
    expect(r.left).toBeGreaterThan(150);
    expect(r.text).toContain(`[… ${r.left} messages in between left out …]`);
  });

  it('bounds max_chars', () => {
    expect(readBudget(undefined)).toBe(IMPORTED_READ_DEFAULT);
    expect(readBudget(10)).toBe(IMPORTED_READ_MIN);
    expect(readBudget(10 ** 9)).toBe(IMPORTED_READ_MAX);
  });
});

describe('the line a filing leaves', () => {
  it('says how many went where', () => {
    expect(filedText([{ name: 'Cafe', count: 5 }, { name: 'Wren', count: 9 }])).toBe('Filed 14 imported sessions: 9 in Wren, 5 in Cafe');
    expect(filedText([{ name: 'Wren', count: 3 }])).toBe('Filed 3 imported sessions in Wren');
    expect(filedText([{ name: null, count: 1 }])).toBe('Filed 1 imported session with no project');
    expect(unfiledText(14)).toBe('Put 14 imported sessions back where they were');
  });

  it('says what changes on Kestrel Connect by the project’s switch, and nothing while Connect holds nothing', () => {
    const off = (p: string | null) => p === 'cafe';
    const name = (p: string | null) => (p === 'cafe' ? 'Cafe' : (p ?? 'sessions with no project'));
    const moves = [{ from: null, to: 'cafe' }, { from: null, to: 'cafe' }, { from: 'cafe', to: 'wren' }, { from: null, to: 'wren' }];
    expect(heldText(moves, off, name)).toBe('2 are no longer held on Kestrel Connect: Cafe is kept off it. 1 is now held on Kestrel Connect');
    expect(heldText(moves, null, name)).toBe('');
    expect(withHeld('Filed 1 imported session in Wren', '')).toBe('Filed 1 imported session in Wren');
  });
});
