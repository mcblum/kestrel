// One way only (Matt, 2026-12-20): "100% of these operations happening in the same way, and no other way for a card
// to make it into the pipeline, so that it doesn't recur." This file fails the build when:
// 1. an operation that names a session, run, workstream, project or job is neither carried by the funnel (`held`) nor
//    given a technical reason it cannot be (`notHeld`);
// 2. a held operation has no handler, or its kind no holders, registered with the funnel;
// 3. the Connect dispatcher handles a held operation itself instead of handing it to the funnel;
// 4. anything but the funnel (@kestrel/held) and the Connect transport asks another computer directly;
// 5. code or copy sends a person to another computer ("change it there", "Open it on …", "Read only here") or hides
//    a control with one of the helpers that decided by where an item is held.
//
// There are no exceptions: every match fails the build. Never add an allow list here; carry the operation through the
// funnel instead, or, for an operation that truly cannot be carried, give it `notHeld` with its 100% technical reason.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONNECT_OPS, type ConnectOp } from '@kestrel/agent-contract/shared/connect-ops';
import { HELD_KINDS } from '@kestrel/agent-contract/shared/held';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const ITEM_FIELDS = ['sessionId', 'toId', 'childId', 'parentId', 'run', 'workstreamId', 'jobId', 'projectId'];

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (name === 'node_modules' || name === 'dist') continue;
    if (statSync(join(ROOT, rel)).isDirectory()) out.push(...sources(rel));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(rel);
  }
  return out;
}

const SERVER = sources('server/src');
const HELD = sources('packages/held/src');
const ALL = [...SERVER, ...HELD, ...sources('ui/src'), ...sources('packages/agent-contract/src')];
const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');

/** Files matching `pattern`, each with what matched. */
function matching(files: readonly string[], pattern: RegExp): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of files) {
    const hits = [...read(file).matchAll(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`))].map((m) => m[0]);
    if (hits.length) found.set(file, hits);
  }
  return found;
}

/** Fails on anything found, naming each file and what matched. */
function none(found: Map<string, string[]>, what: string): void {
  const lines = [...found].map(([f, hits]) => `${f}: ${hits.join(' | ')}`);
  expect(lines, `${what} outside the funnel. Carry it through the funnel, @kestrel/held (perform / handle), instead:\n${lines.join('\n')}`).toEqual([]);
}

// ---- 1. Every operation on an item is decided --------------------------------------------------------------------

describe('every operation that names an item goes through the funnel, or says why it cannot', () => {
  it('is held or notHeld', () => {
    const undecided = (Object.keys(CONNECT_OPS) as ConnectOp[]).filter((op) => {
      const spec = CONNECT_OPS[op];
      return spec.fields.some((f) => ITEM_FIELDS.includes(f)) && !spec.held && !spec.notHeld;
    });
    none(new Map(undecided.map((op) => [op, [op]])), 'An operation on an item neither held nor notHeld');
  });

  it('names a real argument, or AT for a chosen computer', () => {
    for (const [op, spec] of Object.entries(CONNECT_OPS)) {
      if (!spec.held) continue;
      expect(HELD_KINDS, op).toContain(spec.held.kind);
      if (spec.held.by === '@') expect(spec.held.kind, op).toBe('computer');
      else expect(spec.fields, op).toContain(spec.held.by);
    }
  });
});

// ---- 2. Every held operation is registered ------------------------------------------------------------------------

describe('the funnel carries every held operation', () => {
  const registrations = [...SERVER, ...HELD.filter((f) => !f.endsWith('/funnel.ts'))].map(read).join('\n');
  it('has a handler for each, and holders for each kind', () => {
    const held = (Object.keys(CONNECT_OPS) as ConnectOp[]).filter((op) => CONNECT_OPS[op].held);
    expect(held.filter((op) => !registrations.includes(`.handle('${op}'`)), 'held operations without .handle(...)').toEqual([]);
    const kinds = [...new Set(held.map((op) => CONNECT_OPS[op].held!.kind))];
    expect(kinds.filter((k) => !registrations.includes(`.holdersOf('${k}'`)), 'kinds without .holdersOf(...)').toEqual([]);
  });
});

// ---- 3. The dispatcher hands held operations over ----------------------------------------------------------------

describe('the dispatcher', () => {
  it('has no case of its own for a held operation', () => {
    const text = read('server/src/connect/dispatcher.ts');
    const own = (Object.keys(CONNECT_OPS) as ConnectOp[]).filter((op) => CONNECT_OPS[op].held && (text.includes(`case '${op}'`) || text.includes(`op === '${op}'`)));
    expect(own, 'held operations the dispatcher handles itself; register them with the funnel instead').toEqual([]);
  });
});

// ---- 4. Nobody else asks another computer -------------------------------------------------------------------------

/** The Connect transport itself: how the funnel's port reaches another computer. Permanent. */
const TRANSPORT = new Set(['server/src/delegate-elsewhere/port.ts', 'server/src/connect/link/connect.ts']);

describe('only the funnel asks another computer', () => {
  it('finds no direct ask outside the funnel and the transport', () => {
    const ops = Object.keys(CONNECT_OPS).map((op) => op.replace('.', '\\.')).join('|');
    const asks = new RegExp(`\\b(?:elsewhere[?!]?|port|remote|startSource|deps|away)\\.ask\\(|\\.ask\\([^,()]+,\\s*'(?:${ops})'`);
    const files = SERVER.filter((f) => !TRANSPORT.has(f));
    none(matching(files, asks), 'A direct ask of another computer');
  });
});

// ---- 5. Nothing sends a person to another computer, or hides a control by where an item is -----------------------

const GO_THERE = /computer[^'"`\n]{0,80}\b(?:answer|move|change|open|approve|edit) it there\b|can only be (?:done|changed) (?:there|on)\b|is changed there\b|[Cc]hanged only at\b|available only on\b|Open it on one of\b|Read only here|set at \{[^}]+\} itself/;

/** Helpers that decided whether to offer a control by where an item is held. */
const HIDES = /\bisHere\(|\bpaneThere\(|\bAWAY_TABS\b|<HeldElsewhere\b/;

describe('nothing sends a person to the computer that holds an item', () => {
  it('has no "go there" words', () => none(matching(ALL, GO_THERE), 'Words sending a person to another computer'));
  it('hides no control by where its item is held', () => none(matching(ALL.filter((f) => !f.startsWith('server/')), HIDES), 'A control hidden by where its item is'));
});
