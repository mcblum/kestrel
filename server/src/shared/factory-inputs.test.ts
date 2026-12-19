// A factory's inputs (shared/factory-inputs.ts): each named, checked and stored per field of the factories' book; a pin
// names one of the factory's workflows and, optionally, one of its projects; The Nest takes none; an input as words never
// shows an address; inputs a workflow's definition carried are moved once, and moving them again makes nothing new; an
// input pinned to a kept-off project or holding a key never leaves the computer.
import { describe, expect, it } from 'vitest';
import { bookWithNewFactory, keptFactories, travellingFactories } from '@kestrel/agent-contract/shared/account-factories';
import { NEST_ID } from '@kestrel/agent-contract/shared/factory-ids';
import {
  allFactoryInputs, bookWithInput, bookWithoutInput, cleanInput, factoryInputOff, factoryInputProblem, factoryInputsOf, FACTORY_INPUTS_MAX, inputWords,
  movedInputs, NEST_TAKES_NO_INPUTS, pinnedRoute, type FactoryInput, type InputContext,
} from '@kestrel/agent-contract/shared/factory-inputs';
import { INPUTS_OFF } from '@kestrel/agent-contract/shared/workflow-input';

const APP = 'example.com/app';
const IOS = 'example.com/ios';
const ctx: InputContext = {
  factory: { id: 'shop', name: 'Shop', projects: [APP, IOS] },
  others: [{ id: 'errors', name: 'Errors' }],
  workflows: [
    { id: 'w1', name: 'Triage', factory: 'shop', project: 'all' },
    { id: 'w2', name: 'iOS fixes', factory: 'shop', project: IOS },
    { id: 'w3', name: 'Elsewhere', factory: 'other', project: 'all' },
  ],
};
const hook = { kind: 'hook', id: null, signature: null, dedupe: null };
const ticket = { kind: 'ticket', assigned: true };

describe('an input of a factory', () => {
  it('is named, short, one of its kind, and unique in its factory', () => {
    expect(factoryInputProblem({ name: 'Billing', spec: hook }, ctx)).toBeNull();
    expect(factoryInputProblem({ name: '', spec: hook }, ctx)).toContain('short name');
    expect(factoryInputProblem({ name: 'x'.repeat(41), spec: hook }, ctx)).toContain('at most 40');
    expect(factoryInputProblem({ name: 'errors', spec: hook }, ctx)).toBe('This factory already has an input called "Errors". Give this one another name.');
    expect(factoryInputProblem({ name: 'Errors', spec: hook }, ctx, 'errors')).toBeNull();
    expect(factoryInputProblem({ name: ['ghp_', 'a'.repeat(36)].join(''), spec: hook }, ctx)).toContain('looks like it holds a secret');
    expect(factoryInputProblem({ name: 'Bad', spec: { kind: 'email' } }, ctx)).toContain('The input "Bad"');
    expect(factoryInputProblem({ name: 'Bad', spec: ticket, on: 'yes' }, ctx)).toContain('true or false');
  });

  it('is refused in The Nest and past the bound, with the reason', () => {
    expect(factoryInputProblem({ name: 'Inbox', spec: hook }, { ...ctx, factory: { id: NEST_ID, name: 'The Nest', projects: [], builtIn: true } })).toBe(NEST_TAKES_NO_INPUTS);
    const full = { ...ctx, others: Array.from({ length: FACTORY_INPUTS_MAX }, (_, n) => ({ id: `i${n}`, name: `Input ${n}` })) };
    expect(factoryInputProblem({ name: 'One more', spec: hook }, full)).toBe(`A factory can have at most ${FACTORY_INPUTS_MAX} inputs.`);
  });

  it('pins one of its factory\'s workflows, by id or name, and a project of the factory the workflow works in', () => {
    expect(factoryInputProblem({ name: 'iOS', spec: ticket, pin: { workflow: 'iOS fixes', project: IOS } }, ctx)).toBeNull();
    expect(factoryInputProblem({ name: 'iOS', spec: ticket, pin: { workflow: 'w3', project: null } }, ctx)).toBe('w3 is not a workflow of Shop. Send it to one of Triage, iOS fixes, or to the foreman.');
    expect(factoryInputProblem({ name: 'iOS', spec: ticket, pin: { workflow: 'w1', project: 'example.com/web' } }, ctx)).toContain('is not a project of Shop');
    expect(factoryInputProblem({ name: 'iOS', spec: ticket, pin: { workflow: 'w2', project: APP } }, ctx)).toBe(`iOS fixes works only in ${IOS}, so an input sending to it cannot name ${APP}.`);
    expect(cleanInput({ name: ' iOS ', spec: ticket, pin: { workflow: 'iOS fixes', project: null } }, { id: 'i1', factory: 'shop', at: 5 }, ctx.workflows))
      .toEqual({ id: 'i1', factory: 'shop', name: 'iOS', on: true, pin: { workflow: 'w2', project: null }, spec: { kind: 'ticket', source: null, assigned: true, label: null }, at: 5 });
  });

  it('says where what arrives goes: the pin, the workflow\'s own project, the one it is about, else the foreman', () => {
    expect(pinnedRoute({ pin: null }, APP, { project: 'all' }, [APP])).toBeNull();
    expect(pinnedRoute({ pin: { workflow: 'w1', project: IOS } }, APP, { project: 'all' }, [APP, IOS])).toEqual({ workflow: 'w1', project: IOS });
    expect(pinnedRoute({ pin: { workflow: 'w2', project: null } }, null, { project: IOS }, [APP, IOS])).toEqual({ workflow: 'w2', project: IOS });
    expect(pinnedRoute({ pin: { workflow: 'w1', project: null } }, APP, { project: 'all' }, [APP, IOS])).toEqual({ workflow: 'w1', project: APP });
    expect(pinnedRoute({ pin: { workflow: 'w1', project: null } }, null, { project: 'all' }, [APP, IOS])).toBeNull();
  });

  it('is off by its own switch or its kind\'s, and said in words without an address', () => {
    const input: FactoryInput = { id: 'errors', factory: 'shop', name: 'Errors', on: true, pin: { workflow: 'w1', project: null }, spec: { kind: 'hook', id: 'h_0123456789abcdef', signature: 'X-Signature', dedupe: null }, at: 0 };
    expect(factoryInputOff(input, INPUTS_OFF)).toContain('Settings → Factories → Inputs');
    expect(factoryInputOff({ ...input, on: false }, { ...INPUTS_OFF, hook: true })).toBe('"Errors" is switched off.');
    expect(factoryInputOff(input, { ...INPUTS_OFF, hook: true })).toBeNull();
    const words = inputWords(input, (id) => (id === 'w1' ? 'Triage' : null));
    expect(words).toBe('Errors: An incoming address, signed by the sender; always goes to Triage.');
    expect(words).not.toContain('h_0123456789abcdef');
    expect(inputWords({ ...input, pin: null, on: false }, () => null)).toContain('goes to the foreman (switched off)');
  });

  it('is stored per field of the factories\' book, and removing one leaves the others', () => {
    const a: FactoryInput = { id: 'errors', factory: 'shop', name: 'Errors', on: true, pin: null, spec: { kind: 'hook', id: 'h_0123456789abcdef', signature: null, dedupe: null }, at: 1 };
    const b: FactoryInput = { ...a, id: 'billing', name: 'Billing', spec: { ...a.spec, id: 'h_fedcba9876543210' } as FactoryInput['spec'] };
    const shop = bookWithNewFactory({}, 'shop', { at: 0, by: 'dev-a' }, { name: 'Shop', projects: [APP] }, 0);
    let book = bookWithInput(bookWithInput(shop, a, 1), b, 2);
    expect(factoryInputsOf(book, 'shop').map((i) => i.name).sort()).toEqual(['Billing', 'Errors']);
    book = bookWithoutInput(book, 'shop', 'errors', 3);
    expect(allFactoryInputs(book).map((i) => i.name)).toEqual(['Billing']);
  });
});

describe('the inputs a workflow\'s definition carried', () => {
  const legacy = { workflow: { id: 'w2', name: 'iOS fixes', factory: 'shop', project: IOS }, inputs: [{ kind: 'session' }, { kind: 'ticket', source: null, assigned: true, label: null }, { kind: 'hook', id: 'h_0123456789abcdef', signature: null, dedupe: '/issue/id' }] } as never;

  it('become inputs of its factory pinned to it, and moving them again makes nothing new', () => {
    const moved = movedInputs(legacy, [], 7);
    expect(moved).toEqual([
      { id: 'w-w2-1', factory: 'shop', name: 'iOS fixes tickets', on: true, pin: { workflow: 'w2', project: IOS }, spec: { kind: 'ticket', source: null, assigned: true, label: null }, at: 7 },
      { id: 'w-w2-2', factory: 'shop', name: 'iOS fixes address', on: true, pin: { workflow: 'w2', project: IOS }, spec: { kind: 'hook', id: 'h_0123456789abcdef', signature: null, dedupe: '/issue/id' }, at: 7 },
    ]);
    expect(movedInputs(legacy, moved, 8)).toEqual([]);
  });

  it('take another name when the factory already has the one they would get', () => {
    const taken: FactoryInput = { id: 'x', factory: 'shop', name: 'iOS fixes tickets', on: true, pin: null, spec: { kind: 'ticket', source: null, assigned: true, label: null }, at: 0 };
    expect(movedInputs(legacy, [taken], 1)[0]!.name).toBe('iOS fixes tickets 2');
  });
});

describe('across the account', () => {
  const shop = bookWithNewFactory({}, 'shop', { at: 0, by: 'dev-a' }, { name: 'Shop', projects: [APP, IOS] }, 0);
  const book = (pin: FactoryInput['pin'], name = 'Errors') => bookWithInput(shop, { id: 'errors', factory: 'shop', name, on: true, pin, spec: { kind: 'ticket', source: null, assigned: true, label: null }, at: 1 }, 1);

  it('an input travels and is kept, unless it is pinned to a kept-off project', () => {
    const fields = book({ workflow: 'w1', project: APP });
    const KEY = 'f|shop|i|errors';
    expect(Object.keys(travellingFactories(fields, { keptOff: [], me: 'dev-a' }))).toContain(KEY);
    expect(Object.keys(travellingFactories(fields, { keptOff: [APP], me: 'dev-a' }))).not.toContain(KEY);
    expect(Object.keys(travellingFactories(book(null, ['glpat-', 'b'.repeat(24)].join('')), { keptOff: [], me: 'dev-a' }))).not.toContain(KEY);
    expect(Object.keys(keptFactories(fields))).toContain(KEY);
  });
});
