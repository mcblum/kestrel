// A factory's card templates (docs/designs/factory-cards.md, section 2, "A factory's library"): the templates its
// workflows name by id, each a field of the factories' book of its own, so two computers changing two templates both keep
// their change and removing one never touches another:
//
//   f|<factory>|c|<template>   the template as JSON text; null once removed
//
// A workflow that names a template copies it into its own definition when it is saved, so a run always draws the
// version it was saved with: changing a template here changes no workflow until that workflow is saved again. Which
// workflows hold an older copy is said by comparing digests (`templateDigest`). The Nest has no library. Every refusal
// is worded here. Pure and browser-safe.
import { stampSet, type Fields, type FieldValue } from '../sidebar/arrangement.ts';
import { CARD_TEMPLATES_MAX, isCardId, parseTemplate, templateDigest, type CardTemplate } from './factory-cards.ts';
import { NEST_ID, NEST_NAME } from './factory-ids.ts';
import { holdsKey } from '../projects/project-material-record.ts';

export const cardKeyOf = (factory: string, template: string): string => `f|${factory}|c|${template}`;

export const cardKeyParts = (key: string): { factory: string; id: string } | null => {
  const m = /^f\|([^|]+)\|c\|([^|]+)$/.exec(key);
  return m && isCardId(m[2]) ? { factory: m[1]!, id: m[2]! } : null;
};

/** A stored template read back; null when it is not one (a removed one, or one that no longer checks). */
export function cardOfField(key: string, value: unknown): CardTemplate | null {
  if (!cardKeyParts(key) || typeof value !== 'string') return null;
  try {
    const read = parseTemplate(JSON.parse(value));
    return read.ok ? read.value : null;
  } catch {
    return null;
  }
}

/** A factory's templates by id, in id order. */
export function factoryCardsOf(book: Fields, factory: string): Record<string, CardTemplate> {
  const out: [string, CardTemplate][] = [];
  const start = `f|${factory}|c|`;
  for (const [k, stamped] of Object.entries(book)) {
    if (!k.startsWith(start)) continue;
    const template = cardOfField(k, stamped[1]);
    if (template) out.push([cardKeyParts(k)!.id, template]);
  }
  return Object.fromEntries(out.sort(([a], [b]) => a.localeCompare(b)));
}

/** Why a template cannot be saved in a factory, or null. `exists` is whether the factory is in the book. */
export function cardTemplateRefusal(book: Fields, factory: string, id: string, raw: unknown, exists: boolean): { problem: string; path?: string } | null {
  if (factory === NEST_ID) return { problem: `${NEST_NAME} is built into Kestrel and has no card templates of its own.` };
  if (!exists) return { problem: 'There is no such factory.' };
  if (!isCardId(id)) return { problem: 'A template id is a letter, then up to 39 letters, digits, - or _.' };
  const read = parseTemplate(raw, id);
  if (!read.ok) return { problem: `The template cannot be saved. ${read.problem}`, path: read.path };
  if (holdsKey(JSON.stringify(read.value))) return { problem: 'The template looks like it holds a secret. Templates are shared with every computer of the account.' };
  const have = Object.keys(factoryCardsOf(book, factory));
  if (!have.includes(id) && have.length >= CARD_TEMPLATES_MAX) return { problem: `A factory holds at most ${CARD_TEMPLATES_MAX} card templates. Remove one first.` };
  return null;
}

/** The book with a template saved (checked first with `cardTemplateRefusal`), or removed with null. */
export function bookWithCardTemplate(book: Fields, factory: string, id: string, template: CardTemplate | null, now: number): Fields {
  const value: FieldValue = template === null ? null : JSON.stringify(template);
  return stampSet(book, { [cardKeyOf(factory, id)]: value }, now);
}

/** One template of a library as a page lists it: which workflows of the factory name it, and whether their copy is this one. */
export interface CardTemplateUse {
  workflow: string;
  name: string;
  current: boolean;
}

export interface CardTemplateListing {
  id: string;
  template: CardTemplate;
  digest: string;
  usedBy: CardTemplateUse[];
}

/** A library listed against its factory's workflows (each with the copies its definition holds). */
export function cardListing(library: Readonly<Record<string, CardTemplate>>, workflows: readonly { id: string; name: string; cards?: Readonly<Record<string, CardTemplate>> }[]): CardTemplateListing[] {
  return Object.entries(library).map(([id, template]) => {
    const digest = templateDigest(template);
    const usedBy = workflows.filter((w) => w.cards?.[id]).map((w) => ({ workflow: w.id, name: w.name, current: templateDigest(w.cards![id]!) === digest }));
    return { id, template, digest, usedBy };
  });
}
