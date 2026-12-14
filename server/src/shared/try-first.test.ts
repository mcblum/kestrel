import { describe, expect, it } from 'vitest';
import { asTryFirstRecord, needsBrowser, needsSimulator, notTriedLine, tryFirstStep, type TryFirstInputs } from './try-first.ts';

const qa = { id: 'a1', name: 'QA', role: 'verify', run: { command: 'pnpm dev', ready: 'it says ready', url: 'http://localhost:5173' } };
const base: TryFirstInputs = { on: true, kind: 'build', done: true, changed: true, state: 'abc:1', tried: [], verifier: qa, cannotRun: null, noBrowser: null, noSimulator: null };

describe('tryFirstStep', () => {
  it('starts the verify agent for a build part that changed a file', () => {
    expect(tryFirstStep(base)).toEqual({ type: 'start', agent: qa, state: 'abc:1' });
  });

  it('does nothing while the setting is off, for another kind, a part that changed nothing, or with no verify agent', () => {
    expect(tryFirstStep({ ...base, on: false }).type).toBe('none');
    expect(tryFirstStep({ ...base, kind: 'design' }).type).toBe('none');
    expect(tryFirstStep({ ...base, kind: null }).type).toBe('none');
    expect(tryFirstStep({ ...base, done: false }).type).toBe('none');
    expect(tryFirstStep({ ...base, changed: false }).type).toBe('none');
    expect(tryFirstStep({ ...base, verifier: null }).type).toBe('none');
  });

  it('never tries the same state twice', () => {
    expect(tryFirstStep({ ...base, tried: ['abc:1'] }).type).toBe('none');
    expect(tryFirstStep({ ...base, tried: ['abc:0'] }).type).toBe('start');
  });

  it('says why it was not tried, without holding the report', () => {
    expect(tryFirstStep({ ...base, cannotRun: 'Codex is not signed in.' })).toEqual({ type: 'not-tried', reason: 'Codex is not signed in.', state: 'abc:1' });
    expect(tryFirstStep({ ...base, noBrowser: 'Worker node 1 has no browser.' })).toMatchObject({ type: 'not-tried', reason: 'Worker node 1 has no browser.' });
    expect(tryFirstStep({ ...base, state: null })).toMatchObject({ type: 'not-tried' });
  });

  it('asks for a simulator only where the run opens an app', () => {
    const app = { ...qa, run: { command: 'xcodebuild', ready: '', url: 'myapp://home' } };
    expect(tryFirstStep({ ...base, verifier: app, noSimulator: 'Worker node 1 is not a Mac with Xcode.', noBrowser: 'none' })).toMatchObject({ type: 'not-tried', reason: 'Worker node 1 is not a Mac with Xcode.' });
    expect(tryFirstStep({ ...base, noSimulator: 'not a Mac' }).type).toBe('start');
  });
});

describe('needsSimulator / needsBrowser', () => {
  it('reads the address', () => {
    expect(needsSimulator(null)).toBe(false);
    expect(needsSimulator({ command: '', ready: '', url: 'kestrel://x' })).toBe(true);
    expect(needsBrowser({ command: '', ready: '', url: 'https://x' })).toBe(true);
    expect(needsBrowser({ command: '', ready: '', url: '' })).toBe(false);
  });
  it('words the line', () => expect(notTriedLine('QA', 'no browser.')).toBe('Not tried by QA: no browser.'));
});

describe('what a Build part keeps about being tried, across a restart', () => {
  it('reads back what was stored, and leaves out what cannot be read', () => {
    const kept = { held: { verifierId: 'v1', agent: 'Coastal QA', detail: 'Finished.' }, tried: ['abc', 'def'], line: null };
    expect(asTryFirstRecord(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(asTryFirstRecord({ held: { verifierId: 7 }, tried: ['abc', 3], line: '' })).toEqual({ held: null, tried: ['abc'], line: null });
    expect(asTryFirstRecord({ held: null, tried: [], line: null })).toBeNull();
    expect(asTryFirstRecord('nonsense')).toBeNull();
  });
});
