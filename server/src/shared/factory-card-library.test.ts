import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bookWithNewFactory, keptFactories, travellingFactories, NEST_ID } from '@kestrel/agent-contract/shared/account-factories';
import { bookWithCardTemplate, cardKeyOf, cardListing, cardTemplateRefusal, factoryCardsOf } from '@kestrel/agent-contract/shared/factory-card-library';
import { CARD_TEMPLATE_SIZE_MAX, CARD_TEMPLATES_MAX, parseTemplate, templateDigest, type CardTemplate } from '@kestrel/agent-contract/shared/factory-cards';
import { draftOfArgs, type FactoryDraft } from '@kestrel/agent-contract/shared/factory-draft';
import { draftPlan, standInIds, type DraftWorld } from './factory-draft-check.ts';
import { BUILT_IN_ROLES } from '@kestrel/agent-contract/shared/roles';
import { parseWorkflow, workflowText } from '@kestrel/agent-contract/shared/workflow';
import { NOBODY } from '@kestrel/agent-contract/shared/who-does-what';

const F = 'f-1';
const raw = (title = 'Plan'): Record<string, unknown> => ({ title, slots: { summary: { kind: 'text', label: 'Summary', required: true } }, blocks: [{ type: 'text', from: 'summary' }] });
const tpl = (title = 'Plan'): CardTemplate => {
  const read = parseTemplate(raw(title));
  if (!read.ok) throw new Error(read.problem);
  return read.value;
};
const withFactory = () => bookWithNewFactory({}, F, { at: 1, by: 'm1' }, { name: 'Ops', projects: ['example.org/a'] }, 1);

describe("a factory's card library", () => {
  it('keeps each template as a field of its own, and a removal as its tombstone', () => {
    let book = bookWithCardTemplate(withFactory(), F, 'plan', tpl(), 2);
    book = bookWithCardTemplate(book, F, 'verify', tpl('Verify'), 3);
    expect(Object.keys(factoryCardsOf(book, F))).toEqual(['plan', 'verify']);
    book = bookWithCardTemplate(book, F, 'plan', null, 4);
    expect(Object.keys(factoryCardsOf(book, F))).toEqual(['verify']);
    expect(book[cardKeyOf(F, 'plan')]?.[1]).toBeNull();
    expect(keptFactories(book)[cardKeyOf(F, 'plan')]).toBeDefined();
  });

  it('drops a stored template that no longer reads, and one of a factory that is gone', () => {
    const book = { ...withFactory(), [cardKeyOf(F, 'bad')]: [2, JSON.stringify({ title: 'x', blocks: [{ type: 'html' }] })], [cardKeyOf('f-gone', 'plan')]: [2, JSON.stringify(tpl())] } as ReturnType<typeof withFactory>;
    const kept = keptFactories(book);
    expect(kept[cardKeyOf(F, 'bad')]).toBeUndefined();
    expect(kept[cardKeyOf('f-gone', 'plan')]).toBeUndefined();
  });

  it('travels with its factory, but not with a key shape in it', () => {
    let book = bookWithCardTemplate(withFactory(), F, 'plan', tpl(), 2);
    book = { ...book, [cardKeyOf(F, 'leaky')]: [3, JSON.stringify(raw('api_key = abcd1234efgh5678'))] } as typeof book;
    const sent = travellingFactories(book, { me: 'm1', keptOff: [] });
    expect(sent[cardKeyOf(F, 'plan')]).toBeDefined();
    expect(sent[cardKeyOf(F, 'leaky')]).toBeUndefined();
  });

  it('refuses The Nest, an unknown factory, a bad id or template, a secret and a full library, each in words', () => {
    const book = withFactory();
    expect(cardTemplateRefusal(book, NEST_ID, 'plan', raw(), true)?.problem).toContain('built into Kestrel');
    expect(cardTemplateRefusal(book, 'nope', 'plan', raw(), false)?.problem).toBe('There is no such factory.');
    expect(cardTemplateRefusal(book, F, '1bad', raw(), true)?.problem).toContain('template id');
    expect(cardTemplateRefusal(book, F, 'plan', { ...raw(), blocks: [{ type: 'text', text: 'x', href: 'https://example.com' }] }, true)).toMatchObject({ path: 'plan.blocks[0].href' });
    expect(cardTemplateRefusal(book, F, 'plan', raw('password = hunter2hunter2'), true)?.problem).toBeTruthy();
    expect(cardTemplateRefusal(book, F, 'plan', { ...raw(), summary: 'x'.repeat(CARD_TEMPLATE_SIZE_MAX) }, true)?.problem).toContain(String(CARD_TEMPLATE_SIZE_MAX));
    let full = book;
    for (let i = 0; i < CARD_TEMPLATES_MAX; i++) full = bookWithCardTemplate(full, F, `t${i}`, tpl(), 2);
    expect(cardTemplateRefusal(full, F, 'one-more', raw(), true)?.problem).toContain(`at most ${CARD_TEMPLATES_MAX}`);
    expect(cardTemplateRefusal(full, F, 't0', raw('Changed'), true)).toBeNull();
    expect(cardTemplateRefusal(book, F, 'plan', raw(), true)).toBeNull();
  });

  it('lists which workflows name a template and whether their copy is the current one', () => {
    const listing = cardListing({ plan: tpl('New') }, [
      { id: 'w1', name: 'Fresh', cards: { plan: tpl('New') } },
      { id: 'w2', name: 'Stale', cards: { plan: tpl('Old') } },
      { id: 'w3', name: 'Other' },
    ]);
    expect(listing[0]).toMatchObject({ id: 'plan', digest: templateDigest(tpl('New')), usedBy: [{ workflow: 'w1', current: true }, { workflow: 'w2', current: false }] });
  });
});

describe('a workflow naming a library template', () => {
  const def = { name: 'Uses it', start: 'draft', stages: { draft: { does: { role: 'build' }, prompt: 'Draft.', card: { template: 'plan' }, to: [{ stage: 'end' }] } } };
  const known = { roles: BUILT_IN_ROLES, agents: [] };

  it('copies the library version in, and the library wins over an older copy it carries', () => {
    const first = parseWorkflow(def, { ...known, cards: { plan: tpl('Old') } });
    expect(first.ok && first.workflow.cards?.plan?.title).toBe('Old');
    const again = parseWorkflow({ ...def, cards: { plan: raw('Old') } }, { ...known, cards: { plan: tpl('New') } });
    expect(again.ok && again.workflow.cards?.plan?.title).toBe('New');
  });

  it('keeps its own copy when the library has none, and is refused with neither', () => {
    const own = parseWorkflow({ ...def, cards: { plan: raw('Mine') } }, known);
    expect(own.ok && own.workflow.cards?.plan?.title).toBe('Mine');
    const none = parseWorkflow(def, known);
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.path).toBe('stages.draft.card.template');
  });
});

describe('a factory draft with card templates', () => {
  const world = (cards: Record<string, CardTemplate> = {}): DraftWorld => ({ factories: [], roles: BUILT_IN_ROLES, agents: [], workflows: [], builtInNames: [], inputs: [], cards, known: ['example.org/a'], who: NOBODY });
  const draftOf = (args: Record<string, unknown>): FactoryDraft => {
    const read = draftOfArgs({ title: 'T', ...args });
    if (!read.ok) throw new Error(read.problem);
    return read.draft;
  };
  const workflow = JSON.stringify({ name: 'Uses it', start: 'draft', stages: { draft: { does: { role: 'build' }, prompt: 'Draft.', card: { template: 'plan' }, to: [{ stage: 'end' }] } } });

  it('saves its templates and resolves its workflows against them', () => {
    const plan = draftPlan(draftOf({ name: 'Ops', projects: ['example.org/a'], cards: { plan: raw() }, workflows: [workflow] }), null, world(), standInIds(), 1);
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(Object.keys(plan.plan.cards)).toEqual(['plan']);
      expect(plan.plan.workflows[0]!.def.cards?.plan?.title).toBe('Plan');
    }
  });

  it('refuses a template that does not check, one it both saves and removes, and a removal of one it does not have', () => {
    const target = { id: F, name: 'Ops', projects: ['example.org/a'] } as never;
    const bad = draftPlan(draftOf({ cards: { plan: { ...raw(), actions: [] } } }), target, world(), standInIds(), 1);
    expect(bad.ok ? '' : bad.problem).toMatch(/^Card templates: .*actions/);
    const both = draftPlan(draftOf({ cards: { plan: raw() }, remove_cards: ['plan'] }), target, world({ plan: tpl() }), standInIds(), 1);
    expect(both.ok ? '' : both.problem).toContain('both saves and removes');
    const missing = draftPlan(draftOf({ remove_cards: ['nope'] }), target, world(), standInIds(), 1);
    expect(missing.ok ? '' : missing.problem).toContain('no card template "nope"');
    const leaves = draftPlan(draftOf({ remove_cards: ['plan'], workflows: [workflow] }), target, world({ plan: tpl() }), standInIds(), 1);
    expect(leaves.ok ? '' : leaves.problem).toContain('there is no card template "plan"');
  });
});

describe('a card gate across Kestrel versions', () => {
  const example = JSON.parse(readFileSync(new URL('./factory-card-examples/infrastructure-operations.json', import.meta.url), 'utf8'));
  const known = { roles: BUILT_IN_ROLES, agents: [] };
  // What a Kestrel from before Factory Cards checks of a gate: `{ "gate": true }` and nothing else.
  const olderReadsGates = (text: string): boolean => Object.values((JSON.parse(text) as { stages: Record<string, { does: Record<string, unknown> }> }).stages).every((s) => !('gate' in s.does) || s.does.gate === true);

  it('is stored as { "gate": "card" }, which an older parser refuses, whichever way it was written', () => {
    for (const gate of [true, 'card']) {
      const def = { ...example, stages: { ...example.stages, authorize: { ...example.stages.authorize, does: { gate } } } };
      const read = parseWorkflow(def, known);
      expect(read.ok).toBe(true);
      if (!read.ok) continue;
      const text = workflowText(read.workflow);
      expect(JSON.parse(text).stages.authorize.does).toEqual({ gate: 'card' });
      expect(olderReadsGates(text)).toBe(false);
      const back = parseWorkflow(JSON.parse(text), known);
      expect(back.ok && back.workflow.stages.authorize!.does).toEqual({ gate: true });
    }
  });

  it('keeps a plain gate as { "gate": true }, and refuses { "gate": "card" } with no card to show', () => {
    const plain = parseWorkflow({ name: 'Plain', start: 'ask', stages: { ask: { does: { gate: true }, prompt: 'Go?', to: [{ stage: 'end', when: 'Yes' }] } } }, known);
    expect(plain.ok && olderReadsGates(workflowText(plain.workflow))).toBe(true);
    const bare = parseWorkflow({ name: 'Bare', start: 'ask', stages: { ask: { does: { gate: 'card' }, prompt: 'Go?', to: [{ stage: 'end', when: 'Yes' }] } } }, known);
    expect(bare.ok ? '' : bare.path).toBe('stages.ask.does.gate');
  });
});
