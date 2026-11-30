// The buttons laid over a sidebar row's right end (a session's Archive, a project's or workstream's ↗, … and +)
// must take the click wherever they overlap the fold chevron after a title (issue 125). The chevron
// (`.fold-toggle`) is positioned with a z-index, and the rows make no stacking context, so a control at a
// lower or equal z-index loses the click to it where a cut title brings the chevron to the row's end.
// Stacking is only a guard: on a session row with a chevron, the marks slot keeps at least the Archive
// button's width even when it is empty, so the title is cut earlier and the chevron never reaches the
// button's place at all.
// There is no DOM here: this reads the real stylesheets and holds those rules.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const stylesDir = new URL('../src/styles/', import.meta.url);

type Rule = { selector: string; decls: Map<string, string>; file: string; index: number };

function rulesOf(file: string): Rule[] {
  const css = readFileSync(new URL(file, stylesDir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Rule[] = [];
  let index = 0;
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = new Map<string, string>();
    for (const decl of match[2].split(';')) {
      const at = decl.indexOf(':');
      if (at > 0) decls.set(decl.slice(0, at).trim(), decl.slice(at + 1).trim());
    }
    for (const selector of splitSelectors(match[1])) rules.push({ selector, decls, file, index: index++ });
  }
  return rules;
}

/** A selector list split at its top-level commas (not those inside `:is(...)` and the like). */
function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(') depth++;
    else if (list[i] === ')') depth--;
    else if (list[i] === ',' && depth === 0) (out.push(list.slice(start, i)), (start = i + 1));
  }
  out.push(list.slice(start));
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** The end of a parenthesised argument starting at `open` (the index of its `(`). */
function closing(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return s.length;
}

type Step = { combinator: string; compound: string };
/** A selector's compounds, each with the combinator before it (' ' for a descendant). */
function stepsOf(selector: string): Step[] {
  const steps: Step[] = [];
  let combinator = ' ';
  let current = '';
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === '(') {
      const end = closing(selector, i);
      current += selector.slice(i, end + 1);
      i = end;
    } else if (ch === ' ' || ch === '>' || ch === '+' || ch === '~') {
      if (current) (steps.push({ combinator, compound: current }), (current = ''), (combinator = ' '));
      if (ch !== ' ') combinator = ch;
    } else current += ch;
  }
  if (current) steps.push({ combinator, compound: current });
  return steps;
}

/** The sets of classes a compound may stand for: its own, each with one of the plain classes of a top-level `:is(...)` list. */
function classSetsOf(compound: string): Set<string>[] {
  const own = new Set<string>();
  const lists: string[][] = [];
  for (let i = 0; i < compound.length; i++) {
    if (compound[i] === '(') i = closing(compound, i);
    else if (compound[i] === '.') own.add(/^[\w-]+/.exec(compound.slice(i + 1))?.[0] ?? '');
    else if (compound.startsWith(':is(', i)) {
      const end = closing(compound, i + 3);
      const args = splitSelectors(compound.slice(i + 4, end));
      if (args.every((a) => /^(\.[\w-]+)+$/.test(a))) lists.push(args);
      i = end;
    }
  }
  if (lists.length === 0) return [own];
  return lists.flatMap((args) => args.map((a) => new Set([...own, ...a.split('.').filter(Boolean)])));
}

/** Whether `selector` ends by targeting `target` (e.g. `.fold-row > .row-more`), in any state: pseudo-classes are ignored and a trailing `:is(.a, .b)` stands for each of its classes. */
function targets(selector: string, target: string): boolean {
  const want = stepsOf(target);
  const have = stepsOf(selector);
  if (have.length < want.length) return false;
  return want.every((step, i) => {
    const got = have[have.length - want.length + i];
    const classes = [...classSetsOf(step.compound)[0]];
    if (i > 0 && got.combinator !== step.combinator) return false;
    return classSetsOf(got.compound).some((set) => classes.every((c) => set.has(c)));
  });
}

/** [ids, classes and pseudo-classes, elements] of a selector, with `:is`, `:not` and `:has` as their most specific argument and `:where` as nothing. */
function specificity(selector: string): [number, number, number] {
  const total: [number, number, number] = [0, 0, 0];
  const add = (s: [number, number, number]) => s.forEach((n, k) => (total[k] += n));
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === '#') (total[0]++, (i += /^[\w-]*/.exec(selector.slice(i + 1))![0].length));
    else if (ch === '.') (total[1]++, (i += /^[\w-]*/.exec(selector.slice(i + 1))![0].length));
    else if (ch === '[') (total[1]++, (i = selector.indexOf(']', i)));
    else if (ch === ':') {
      if (selector[i + 1] === ':') (total[2]++, (i += 1 + /^[\w-]*/.exec(selector.slice(i + 2))![0].length));
      else {
        const name = /^[\w-]*/.exec(selector.slice(i + 1))![0];
        i += name.length;
        if (selector[i + 1] === '(') {
          const end = closing(selector, i + 1);
          const arg = selector.slice(i + 2, end).replace(/^\s*[>+~]\s*/, '');
          i = end;
          if (name === 'where') continue;
          if (name === 'is' || name === 'not' || name === 'has') {
            add(splitSelectors(arg).map(specificity).reduce((a, b) => (compare(a, b) >= 0 ? a : b), [0, 0, 0]));
            continue;
          }
        }
        total[1]++;
      }
    } else if (/[a-z]/i.test(ch) && (i === 0 || /[\s>+~(,]/.test(selector[i - 1]))) (total[2]++, (i += /^[\w-]*/.exec(selector.slice(i + 1))![0].length));
  }
  return total;
}
const compare = (a: readonly number[], b: readonly number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

const rules = readdirSync(stylesDir).filter((f) => f.endsWith('.css')).flatMap(rulesOf);

/** Rules whose selector targets the element itself, in any state or context. */
const anyRulesFor = (target: string) => rules.filter((r) => targets(r.selector, target));
/** Rules that always apply to it: no hover, focus or :has() condition anywhere in the selector. */
const baseRulesFor = (target: string) => anyRulesFor(target).filter((r) => !/:(hover|focus|focus-visible|has|active)\b/.test(r.selector) && !/:[\w-]+$/.test(r.selector));
const zOf = (r: Rule) => (r.decls.has('z-index') ? Number(r.decls.get('z-index')) : undefined);

const caretZ = Math.max(...anyRulesFor('.fold-toggle').map(zOf).filter((z): z is number => z !== undefined && Number.isFinite(z)));

const rowEndControls = ['.tree-row-box > .row-archive', '.fold-row > .row-more', '.fold-row > .row-plus'];

test('the matcher sees a control named in a trailing :is(...) list, and nothing it does not name', () => {
  assert.ok(targets('.kestrel .fold-row:is(:hover, :has(> :focus-visible)) > :is(.row-more, .row-plus)', '.fold-row > .row-more'));
  assert.ok(targets('.kestrel .fold-row:is(:hover, :has(> :focus-visible)) > :is(.row-more, .row-plus)', '.fold-row > .row-plus'));
  assert.ok(targets('.kestrel .workstream-block > .fold-row > .row-more:last-child', '.fold-row > .row-more'));
  assert.ok(!targets('.kestrel .fold-row > .row-more svg', '.fold-row > .row-more'));
  assert.ok(!targets('.kestrel .fold-row .row-more', '.fold-row > .row-more'));
  assert.ok(!targets('.kestrel .fold-row:is(:hover) > :is(.row-open, .side-link)', '.fold-row > .row-more'));
  assert.deepEqual(specificity('.kestrel .studio-sidebar .session-row-marks:empty:not(:has(+ .row-machine))'), [0, 5, 0]);
  assert.deepEqual(specificity('.a:where(.b, .c) > svg::before'), [0, 1, 2]);
});

test('the fold caret after a title is positioned with a z-index (what the row-end controls must stack above)', () => {
  assert.ok(Number.isFinite(caretZ), 'no z-index declared for .fold-toggle; if it was removed, this test can go too');
});

for (const control of rowEndControls) {
  test(`the ${control} laid over a row's end is above the row's fold caret, so a click on it lands there`, () => {
    const base = baseRulesFor(control);
    assert.ok(base.length > 0, `no rule styles ${control}`);
    const position = base.map((r) => r.decls.get('position')).filter(Boolean);
    assert.ok(position.length > 0 && position.every((p) => p !== 'static'), `${control} must be positioned for its z-index to apply (found ${position.join(', ') || 'none'})`);
    const zs = base.map(zOf).filter((z) => z !== undefined);
    assert.ok(zs.length > 0, `${control} declares no z-index, so the .fold-toggle (z-index ${caretZ}) paints and takes clicks above it`);
    for (const r of anyRulesFor(control)) {
      const z = zOf(r);
      if (z !== undefined) assert.ok(z > caretZ, `${r.file}: "${r.selector}" sets z-index ${z}, not above .fold-toggle's ${caretZ}`);
    }
  });
}

// Issue 125, the overlap itself: with no marks, the empty marks slot collapsed and a long title ran to the
// row's padding, so its chevron ended exactly where the Archive button sits, and the button covered it.
test('on a session row with a fold caret, the marks slot is kept and at least as wide as the Archive button, so the caret ends left of it', () => {
  const marks = anyRulesFor('.tree-row > .session-row-marks').concat(anyRulesFor('.session-row-marks')).filter((r, i, all) => all.indexOf(r) === i);
  const onCaretRow = marks.filter((r) => /:has\([^)]*\.fold-toggle/.test(r.selector) && !/:not\([^)]*\.fold-toggle/.test(r.selector));
  assert.ok(onCaretRow.length > 0, 'no rule styles .session-row-marks on a .tree-row that has a .fold-toggle');

  // Not collapsed: every rule that hides the slot is outweighed by a caret-row rule that shows it.
  const shows = onCaretRow.filter((r) => r.decls.has('display') && r.decls.get('display') !== 'none');
  assert.ok(shows.length > 0, 'no caret-row rule gives .session-row-marks a display, so an empty one is hidden');
  for (const hide of marks.filter((r) => r.decls.get('display') === 'none' && !/:not\([^)]*\.fold-toggle/.test(r.selector))) {
    const outweighed = shows.some((s) => {
      const c = compare(specificity(s.selector), specificity(hide.selector));
      return c > 0 || (c === 0 && s.file === hide.file && s.index > hide.index);
    });
    assert.ok(outweighed, `${hide.file}: "${hide.selector}" hides the marks slot on a row with a caret, and no caret-row rule outweighs it`);
  }

  // As wide as the Archive button (RowArchive.tsx: `row-more row-archive`), compared as declared.
  const archiveWidths = [...baseRulesFor('.row-archive'), ...baseRulesFor('.row-more')].map((r) => r.decls.get('width')).filter((w): w is string => !!w);
  assert.ok(archiveWidths.length > 0, 'no width declared for the Archive button (.row-archive or .row-more)');
  const minWidths = onCaretRow.map((r) => r.decls.get('min-width')).filter((w): w is string => !!w);
  assert.ok(minWidths.length > 0, 'no caret-row rule gives .session-row-marks a min-width');
  for (const w of minWidths) assert.ok(archiveWidths.includes(w), `the marks slot's min-width ${w} is not the Archive button's width (${archiveWidths.join(', ')})`);
});
