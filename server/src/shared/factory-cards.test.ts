import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { canonicalJson, digestOf, sha256Hex } from '@kestrel/agent-contract/shared/sha256';
import { cardAtDesk, checkCardData, checkNote, parseDecision, parseTemplate, parseTemplates, resolveCard, CARD_DATA_MAX, CARD_DRAWN_MAX, type CardTemplate } from '@kestrel/agent-contract/shared/factory-cards';

const template = (over: Record<string, unknown> = {}): CardTemplate => {
  const read = parseTemplate({
    title: 'Plan',
    slots: {
      summary: { kind: 'text', label: 'Summary', required: true },
      targets: { kind: 'table', label: 'Targets', required: true, columns: ['Host', 'Action'] },
      risk: { kind: 'risk', label: 'Risk' },
      plan: { kind: 'digest', label: 'Plan digest', required: true },
      until: { kind: 'time', label: 'Valid until' },
    },
    blocks: [
      { type: 'text', from: 'summary' },
      { type: 'table', title: 'Targets', from: 'targets' },
      { type: 'risk', from: 'risk' },
      { type: 'fact', from: 'plan' },
      { type: 'text', text: 'Static words.' },
    ],
    plan: 'plan',
    expires: 'until',
    ...over,
  });
  if (!read.ok) throw new Error(read.problem);
  return read.value;
};
const PLAN = `sha256:${'a'.repeat(64)}`;
const data = { summary: 'Restart two services.', targets: [['web-1', 'restart'], ['web-2', 'restart']], plan: PLAN };

describe('sha256', () => {
  it('matches Node for text of every length around a block', () => {
    for (const text of ['', 'abc', 'é and ✓', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'y'.repeat(1000)]) {
      expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    }
  });
  it('digests values by their canonical JSON, whatever the key order', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: null }] })).toBe('{"a":[2,{"c":null,"d":1}],"b":1}');
    expect(digestOf({ a: 1, b: 2 })).toBe(digestOf({ b: 2, a: 1 }));
    expect(digestOf({ a: 1 })).not.toBe(digestOf({ a: 2 }));
  });
});

describe('parseTemplate', () => {
  it('reads a template and keeps only what it declares', () => {
    const t = template();
    expect(t.slots.targets).toMatchObject({ kind: 'table', columns: ['Host', 'Action'] });
    expect(t.blocks).toHaveLength(5);
    expect(t.plan).toBe('plan');
  });

  it.each([
    [{ blocks: [{ type: 'html', text: '<b>x</b>' }] }, 'blocks[0].type'],
    [{ blocks: [{ type: 'text', text: 'x', style: 'color:red' }] }, 'blocks[0].style'],
    [{ blocks: [{ type: 'text', text: 'x', href: 'https://example.com' }] }, 'blocks[0].href'],
    [{ blocks: [{ type: 'text', from: 'nothing' }] }, 'blocks[0].from'],
    [{ blocks: [{ type: 'table', from: 'summary' }] }, 'blocks[0].from'],
    [{ blocks: [{ type: 'text', from: 'summary', text: 'and static' }] }, 'blocks[0].text'],
    [{ blocks: [{ type: 'diff' }] }, 'blocks[0].from'],
    [{ blocks: [] }, 'blocks'],
    [{ plan: 'summary' }, 'plan'],
    [{ actions: [{ label: 'Run' }] }, 'actions'],
    [{ slots: { x: { kind: 'script', label: 'X' } }, blocks: [{ type: 'text', text: 'a' }] }, 'slots.x.kind'],
    [{ slots: { x: { kind: 'table', label: 'X' } }, blocks: [{ type: 'text', text: 'a' }] }, 'slots.x.columns'],
    [{ title: 'api_key = abcd1234efgh5678' }, 'title'],
  ])('refuses %j at %s', (over, path) => {
    const read = parseTemplate({ ...{ title: 'T', slots: { summary: { kind: 'text', label: 'S' } }, blocks: [{ type: 'text', from: 'summary' }] }, ...over });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.path).toBe(`template.${path}`);
  });

  it('bounds the number of templates and their ids', () => {
    expect(parseTemplates({ 'bad id': { title: 'x', blocks: [{ type: 'text', text: 'x' }] } }).ok).toBe(false);
    const many = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`t${i}`, { title: 'x', blocks: [{ type: 'text', text: 'x' }] }]));
    expect(parseTemplates(many).ok).toBe(false);
  });
});

describe('checkCardData', () => {
  it('accepts data that fits and refuses each way it does not, naming the place', () => {
    const t = template();
    expect(checkCardData(t, data)).toMatchObject({ ok: true });
    const cases: [Record<string, unknown>, string][] = [
      [{ ...data, extra: 'x' }, 'card.extra'],
      [{ targets: data.targets, plan: PLAN }, 'card.summary'],
      [{ ...data, targets: [['web-1']] }, 'card.targets[0]'],
      [{ ...data, plan: 'abc' }, 'card.plan'],
      [{ ...data, until: 'tomorrow' }, 'card.until'],
      [{ ...data, risk: { level: 'severe', text: 'x' } }, 'card.risk.level'],
      [{ ...data, summary: { html: '<script>' } }, 'card.summary'],
      [{ ...data, summary: 'x'.repeat(4001) }, 'card.summary'],
      [{ ...data, summary: 'password = hunter2hunter2' }, 'card.summary'],
    ];
    for (const [given, path] of cases) {
      const read = checkCardData(t, given);
      expect(read.ok, path).toBe(false);
      if (!read.ok) expect(read.path).toBe(path);
    }
  });

  it('never truncates: data over its size is refused', () => {
    const t = template({ slots: { rows: { kind: 'table', label: 'R', columns: ['a', 'b', 'c', 'd'], maxItems: 200 } }, blocks: [{ type: 'table', from: 'rows' }], plan: undefined, expires: undefined });
    const big = Array.from({ length: 200 }, () => ['x'.repeat(200), 'y'.repeat(200), 'z'.repeat(200), 'w'.repeat(200)]);
    const read = checkCardData(t, { rows: big });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.problem).toContain(String(CARD_DATA_MAX));
  });
});

describe('resolveCard', () => {
  it('fills blocks from data, leaves out empty optional ones, and reads plan and expiry', () => {
    const r = resolveCard(template(), { ...data, until: '2026-12-15T18:00:00Z' });
    expect(r.complete).toBe(true);
    expect(r.blocks.map((b) => b.type)).toEqual(['text', 'table', 'fact', 'text']);
    expect(r.blocks[1]).toEqual({ type: 'table', title: 'Targets', columns: ['Host', 'Action'], rows: data.targets });
    expect(r.plan).toBe(PLAN);
    expect(r.expiresAt).toBe(Date.parse('2026-12-15T18:00:00Z'));
  });

  it('is incomplete with no data or data that does not check', () => {
    expect(resolveCard(template(), null)).toMatchObject({ complete: false, incomplete: expect.stringContaining('no card data') });
    expect(resolveCard(template(), { summary: 'x' })).toMatchObject({ complete: false, plan: null });
  });

  it('marks cards a phone cannot draw', () => {
    expect(cardAtDesk(resolveCard(template(), data).blocks, false)).toBeNull();
    expect(cardAtDesk([{ type: 'diff', files: [] }], false)).toContain('diff');
    expect(cardAtDesk([], true)).toContain('form');
  });
});

describe('decisions and notes', () => {
  it('defaults a note rule by role and refuses anything else', () => {
    expect(parseDecision({ role: 'approve' }, 'd')).toEqual({ ok: true, value: { role: 'approve', note: 'none' } });
    expect(parseDecision({ role: 'revise' }, 'd')).toEqual({ ok: true, value: { role: 'revise', note: 'optional' } });
    expect(parseDecision({ role: 'run-script' }, 'd').ok).toBe(false);
    expect(parseDecision({ role: 'approve', action: 'x' }, 'd').ok).toBe(false);
  });
  it('checks a note against its rule', () => {
    expect(checkNote('required', '  ', 'Revise')).toMatchObject({ ok: false });
    expect(checkNote('none', 'why', 'Approve')).toMatchObject({ ok: false });
    expect(checkNote('optional', ' fine ', 'Decline')).toEqual({ ok: true, note: 'fine' });
  });
});

describe('a card that would draw past its bound', () => {
  // One diff slot drawn by nine blocks: data well inside CARD_DATA_MAX draws far more.
  const read = parseTemplate({ title: 'Big', slots: { changes: { kind: 'diff', label: 'Changes', required: true } }, blocks: Array.from({ length: 9 }, () => ({ type: 'diff', from: 'changes' })) });
  if (!read.ok) throw new Error(read.problem);
  const template = read.value;
  const line = `+${'x'.repeat(98)}`;
  const files = Array.from({ length: 20 }, (_, i) => ({ path: `f${i}.txt`, patch: ['@@ -1,0 +1,15 @@', ...Array.from({ length: 15 }, () => line)].join('\n') }));

  it('is refused when reported, so it is never cut short or offered for approval', () => {
    expect(JSON.stringify({ changes: { files } }).length).toBeLessThan(CARD_DATA_MAX);
    const checked = checkCardData(template, { changes: { files } });
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.problem).toContain(String(CARD_DRAWN_MAX));
    const resolved = resolveCard(template, { changes: { files } });
    expect(resolved.complete).toBe(false);
    expect(JSON.stringify(resolved.blocks).length).toBeLessThan(CARD_DRAWN_MAX);
  });

  it('draws one that fits whole', () => {
    const few = files.slice(0, 2);
    expect(checkCardData(template, { changes: { files: few } }).ok).toBe(true);
    expect(resolveCard(template, { changes: { files: few } }).blocks).toHaveLength(9);
  });
});
