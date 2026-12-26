import { describe, expect, it } from 'vitest';
import { BUILT_IN_ROLES } from '../core/roles.ts';
import { parseWorkflow, shownWorkflowText, workflowPlace, workflowRunsOn, type Workflow, type WorkflowKnown } from '../workflows/workflow.ts';
import { computerIdOf, computerLabel, computersById, computersIn, computerWords, NO_ACCOUNT_COMPUTERS, noComputerWhy, type AccountComputers } from './account-computers.ts';

const A = '0b9d6d0e-6c1e-4b8e-9a37-1f0d2c3b4a5e';
const B = '1c8e7f1f-7d2f-4c9f-8b48-2e1c3d4b5a6f';
const C = '2d7f8a2a-8e3a-4daa-9c59-3d2b4c5a6b7e';
const GONE = '3e6a9b3b-9f4b-4ebb-8d6a-4c3a5b6c7d8f';
const read = (...names: [string, string][]): AccountComputers => ({ state: 'read', here: A, computers: names.map(([id, name]) => ({ id, name })) });
const two = read([A, 'Studio'], [B, 'Worker']);
const twins = read([A, 'Studio'], [B, 'Worker'], [C, 'worker']);
const unread: AccountComputers = { ...two, state: 'unread' };

describe('naming a computer', () => {
  it('reads an id, or a name whatever its case and the space around it, to the id', () => {
    expect(computerIdOf(B, two)).toEqual({ id: B });
    expect(computerIdOf('  wORKER ', two)).toEqual({ id: B });
  });

  it('refuses a name nothing or more than one computer has, saying what to write instead', () => {
    expect(computerIdOf('Attic', two)).toEqual({ problem: 'There is no computer "Attic" in your account. The computers are: Studio, Worker.' });
    expect(computerIdOf('Worker', twins)).toEqual({ problem: `More than one computer has that name ("Worker"). Rename one of them, or write the one you mean as Worker (${B}) or worker (${C}).` });
    expect(computerIdOf(`worker (${C})`, twins)).toEqual({ id: C });
    expect((computerIdOf(GONE, two) as { problem: string }).problem).toMatch(/^That computer is not in your account\./);
  });

  it('keeps what was named already, though it means no computer now', () => {
    expect(computerIdOf(GONE, two, [GONE])).toEqual({ id: GONE });
    expect(computerIdOf(computerLabel(GONE, two), two, [GONE])).toEqual({ id: GONE });
    expect(computerIdOf('Attic', two, ['Attic'])).toEqual({ id: 'Attic' });
  });

  it('trusts no name but its own before the list is read, and takes what is written with no account', () => {
    expect(computerIdOf('studio', unread)).toEqual({ id: A });
    expect((computerIdOf('Worker', unread) as { problem: string }).problem).toMatch(/has not read your account's computers yet/);
    expect(computerIdOf(B, unread)).toEqual({ id: B });
    expect(computerIdOf('Worker', NO_ACCOUNT_COMPUTERS)).toEqual({ id: 'Worker' });
    expect(computersIn(['Worker', B, 'Studio'], unread)).toEqual({ ids: [B, A], unknown: ['Worker'] });
  });

  it('is shown by its name now, and every label reads back to the same computer', () => {
    expect([A, B].map((id) => computerLabel(id, two))).toEqual(['Studio', 'Worker']);
    for (const account of [two, twins, unread, NO_ACCOUNT_COMPUTERS]) {
      for (const ref of [A, B, C, GONE, 'Attic']) expect(computerIdOf(computerLabel(ref, account), account, [ref])).toEqual({ id: ref });
    }
    // In a sentence, never the id.
    expect(computerWords([B, GONE, 'Attic'], two)).toBe('Worker, a computer that is not in your account, Attic');
    expect(computerWords([B, GONE], NO_ACCOUNT_COMPUTERS)).toBe('another computer');
  });

  it('reads a name that ends like a label as the computer that has it, never as the one its end names', () => {
    const odd = read([A, `Studio (${B})`], [B, 'Worker']);
    expect(computerIdOf(`Studio (${B})`, odd)).toEqual({ id: A });
    expect(computersById([`Studio (${B})`], odd)).toEqual([A]);
    for (const ref of [A, B]) expect(computerIdOf(computerLabel(ref, odd), odd)).toEqual({ id: ref });
  });

  it('says why nothing can run only once the list was read and none of them is in it', () => {
    expect(noComputerWhy(['Attic'], two)).toBe('No computer can run it: "Attic" is not in your account.');
    expect(noComputerWhy([GONE], two)).toBe('No computer can run it: the computer it runs on is not in your account.');
    expect(noComputerWhy([GONE, 'Attic'], two)).toBe('No computer can run it: none of the computers it runs on is in your account ("Attic" and others).');
    expect(noComputerWhy([GONE, B], two)).toBeNull();
    expect(noComputerWhy([GONE], unread)).toBeNull();
    expect(noComputerWhy([GONE], NO_ACCOUNT_COMPUTERS)).toBeNull();
    expect(noComputerWhy([], two)).toBeNull();
  });
});

describe('a workflow\'s computers', () => {
  const doc = (on: string[]) => ({ name: 'Nightly', on, stages: { look: { does: { role: 'build' }, prompt: 'Look.', to: [{ stage: 'end' }] } } });
  const known = (computers: AccountComputers, keptComputers?: string[]): WorkflowKnown => ({ roles: BUILT_IN_ROLES, agents: [], computers, ...(keptComputers ? { keptComputers } : {}) });
  const parsed = (on: string[], computers: AccountComputers, kept?: string[]): Workflow => {
    const p = parseWorkflow(doc(on), known(computers, kept));
    if (!p.ok) throw new Error(p.problem);
    return p.workflow;
  };

  it('are kept by id, and refused with the place when a name says none or two', () => {
    expect(parsed(['worker', 'Studio'], two).on).toEqual([B, A]);
    expect(() => parsed(['Studio', 'Attic'], two)).toThrow(/^on\[1\]: There is no computer "Attic"/);
    expect(() => parsed(['Worker'], twins)).toThrow(/^on\[0\]: More than one computer/);
    expect(() => parsed(['Studio', A], two)).toThrow('a computer is named twice');
  });

  it('come back the same when the text shown is saved unchanged', () => {
    for (const account of [two, twins, unread, NO_ACCOUNT_COMPUTERS]) {
      const saved = { ...parsed([], two), on: [B, C, GONE, 'Attic'] };
      const again = parseWorkflow(shownWorkflowText(saved, account), known(account, saved.on));
      expect(again).toMatchObject({ ok: true, workflow: { on: saved.on } });
    }
  });

  it('match one way everywhere: by id, or by a name whatever its case', () => {
    expect(workflowRunsOn(['studio '], A, ['Studio'])).toBe(true);
    expect(workflowPlace([B, 'sTUDIO'], A, ['Studio'])).toBe(1);
    expect(workflowPlace([B], A, ['Studio'])).toBe(-1);
    expect(computersById(['studio', A, 'Attic', 'Worker'], twins)).toEqual([A, 'Attic', 'Worker']);
  });
});
