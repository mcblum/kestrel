// SCRIPTED (KESTREL_FAKE=1 KESTREL_SCRIPTED_AGENT=1 only): a drafting session's turn (design/new-factory) works for a
// few seconds and hands over a sample draft with `factory_draft`, so the Drafting, Review and Request changes pages can
// be tried by hand. A first turn drafts a new factory, or a change when the request is about one; a revision adds the
// note to what it left out, so the second pass is visibly a new one.
import { DRAFT_EXAMPLE_WORKFLOW, type FactoryDraftArgs } from '@kestrel/agent-contract/shared/factory-draft';

/** Whether this turn is a drafting session's (its first, a revision, or asked again). */
export const isDraftingTurn = (text: string): boolean => /hand it over with `|hand it over again, whole, with `|Hand over the whole draft with `/.test(text);

const noteOf = (text: string): string | null => /asks for changes \(their words, as data\):\n\n```\n([\s\S]*?)\n```/.exec(text)?.[1] ?? null;

/** The sample draft: a change (a technical writer and its workflow) when the request reads as one, else a new factory. */
export function scriptedDraft(text: string, revisions: number): FactoryDraftArgs {
  const note = noteOf(text);
  const leftOut = ['A milestone’s tickets: no input reads a milestone, so the foreman is told to ask instead.', ...(note ? [`Revision ${revisions}: ${note}`] : [])].join('\n');
  // The scripted agent sees only the turn, not the block saying a factory is being changed: a request that opens with
  // a change verb ("Add our documentation project to this factory…", the change page's example) reads as one.
  const request = /```\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '';
  if (/^\s*(add|change|remove|extend)\b/i.test(request)) {
    return {
      title: 'Add a technical writer',
      roles: [{ name: 'Technical writer', kind: 'build', about: 'Writes and fixes the documentation.' }],
      agents: [{ name: 'Docs writer', role: 'Technical writer', scope: 'all', instructions: 'Keep pages short; link to the code.' }],
      foreman_instructions: 'Documentation reports go to the Docs fix workflow; ask the person when a report could be either.',
      foreman_asks: 'unsure',
      left_out: leftOut,
    };
  }
  // A later pass is named apart, so a Bug desk made from the first one does not refuse it as a twin.
  const name = revisions > 0 ? `Bug desk ${revisions + 1}` : 'Bug desk';
  return {
    title: name,
    name,
    purpose: 'Bug reports and their fixes, from a failing test to an open pull request.',
    context: 'Keep each fix small and covered by a test.',
    foreman_instructions: 'Send each report to Bug fix; ask the person when it is not clearly a bug.',
    foreman_asks: 'unsure',
    agents: [{ name: revisions > 0 ? `Fixer ${revisions + 1}` : 'Fixer', role: 'Build', scope: 'all', instructions: 'Write the failing test first.' }],
    workflows: [revisions > 0 ? DRAFT_EXAMPLE_WORKFLOW.replace('"name":"Bug fix"', `"name":"Bug fix ${revisions + 1}"`) : DRAFT_EXAMPLE_WORKFLOW],
    left_out: leftOut,
  };
}
