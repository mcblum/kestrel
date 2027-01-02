// An addition or a correction to the knowledge base, as an optional action (docs/designs/knowledge.md,
// "Proposing: asked, never blocking"). Proposed by the agent through `knowledge_propose`. It never
// blocks: the turn goes on whatever the user does.
//
// The card shows the entry whole, as it would be committed: what is agreed to is what is read. There
// is no "always": every proposal sends text from this computer to a repository everyone's agents
// read, so each one is looked at. Open pull request opens it; Not now leaves it; Don't ask again
// stops proposals altogether (Settings → Workflow → Knowledge base turns them back on). An opened
// pull request has no Undo: it is closed on the host, where its reviewers already see it.
import { entryPath, PROPOSALS_PER_SESSION } from '@kestrel/agent-contract/factories';
import { AlreadyProposed, MaybeProposed, type OpenedProposal } from '../knowledge/propose.ts';
import { MergedOtherwise } from '../knowledge/merge.ts';
import type { CheckedProposal, ProposalDraft } from '../knowledge/service.ts';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { Pressed, Proposal, SuggestionKind } from './registry.ts';

export const KNOWLEDGE_KIND = 'knowledge';

export interface KnowledgeKindDeps {
  /** The proposal checked for this session (knowledge/service.ts `check`), with the knowledge base's name. Throws a `Refused` with what to do. */
  check(sessionId: string, draft: ProposalDraft): Promise<CheckedProposal & { base: string }>;
  /** Open the pull request for the text the user was shown. Throws a `Refused` with the host's reason. */
  open(id: string, isUpdate: boolean, text: string, reason: string): Promise<OpenedProposal>;
  /** Whether Open pull request also merges it once the host says it is ready (Settings → Workflow → Knowledge base). */
  merges(): Promise<boolean>;
  /** Merge the request `open` made, once the host says it is ready. Throws `MergedOtherwise` when somebody merged it changed, else a `Refused` saying why it was left open. */
  merge(id: string, opened: OpenedProposal): Promise<void>;
  /** Stop proposals: the user's "Don't ask again". */
  never(): Promise<void>;
}

/** The card's answers; with merging on, its yes opens the request and merges it. */
const buttonsOf = (merge: boolean) => [
  { id: 'open', label: merge ? 'Open and merge' : 'Open pull request', primary: true },
  { id: 'deny', label: 'Not now' },
  { id: 'never', label: 'Don’t ask again' },
];

/**
 * Whether an earlier card for the same entry stops another proposal of it: one still open (no duplicate), or one that
 * opened a pull request (the branch check would refuse it anyway). A card the user put off with Not now, or one Kestrel
 * closed because it could not be carried out, does not: the agent may come back with a corrected version.
 */
const blocksAnother = (card: Suggestion): boolean => card.state === 'open' || card.state === 'answered';

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The entry as the card shows it: where it goes, who it applies to, then the text itself. */
function detailOf(checked: CheckedProposal): string {
  const { entry } = checked;
  const scope = entry.scope === 'all' ? 'every repository' : entry.scope.join(', ');
  return [`\`${entryPath(checked.id)}\` · applies to ${scope} · owner ${entry.owner}`, '', `### ${entry.title}`, '', `*${entry.summary}*`, '', entry.body].join('\n');
}

export function knowledgeKind(deps: KnowledgeKindDeps): SuggestionKind {
  return {
    kind: KNOWLEDGE_KIND,
    optional: true,
    dismiss: 'deny',
    async propose(ctx, payload): Promise<Proposal> {
      const title = str(payload.title), summary = str(payload.summary), body = str(payload.body);
      if (!title || !summary || !body) return { type: 'refuse', reason: 'Give a title, a one-line summary and a body.' };
      const appliesTo = payload.applies_to === 'here' ? 'here' : 'everywhere';
      // A card Kestrel closed because it could not be carried out (`expired`: its entry already had a pull request) was
      // not the user's answer and sent nothing, so it does not count toward the limit and does not stop a corrected
      // proposal. One the user answered, Not now included, counts: the limit is about how often they are asked.
      const earlier = ctx.messages.flatMap((m) => (m.suggestion?.kind === KNOWLEDGE_KIND && m.suggestion.state !== 'expired' ? [m.suggestion] : []));
      if (earlier.length >= PROPOSALS_PER_SESSION) return { type: 'skip', text: `This session has proposed ${PROPOSALS_PER_SESSION} entries already, which is the most one session may. Nothing was shown. Carry on.` };
      let checked: CheckedProposal & { base: string };
      try {
        checked = await deps.check(ctx.sessionId, { title, summary, body, appliesTo, ...(str(payload.area) ? { area: str(payload.area) } : {}), ...(str(payload.updates) ? { updates: str(payload.updates) } : {}) });
      } catch (error) {
        return { type: 'refuse', reason: error instanceof Error ? error.message : String(error) };
      }
      const same = earlier.find((e) => e.payload.id === checked.id && blocksAnother(e));
      if (same) return { type: 'skip', text: same.state === 'open' ? 'The user is already being asked about that entry: its card is still open. Carry on.' : 'A pull request was already opened for that entry from this session. Carry on.' };
      const reason = str(payload.reason);
      // Decided when the card is shown, and kept on it: what the button says is what it does.
      const merge = await deps.merges();
      return {
        type: 'show',
        draft: {
          title: checked.isUpdate ? `Propose this correction to ${checked.base}?` : `Propose adding this to ${checked.base}?`,
          ...(reason ? { reason } : {}),
          detail: detailOf(checked),
          payload: { id: checked.id, isUpdate: checked.isUpdate, text: checked.text, title: checked.entry.title, reason, merge },
          buttons: buttonsOf(merge),
        },
      };
    },
    // The card has its link from the moment the request is known to be open. Without one, nobody knows how far it came:
    // the card asks again, and a second yes goes on from what the first left on the remote (knowledge/propose.ts).
    interrupted(suggestion) {
      const title = str(suggestion.payload.title);
      if (suggestion.link) return `Opened a pull request for “${title}”. Kestrel stopped before it saw it merged`;
      return { reopen: 'Kestrel stopped while opening the pull request. Answer again: one that was opened is found, not opened twice' };
    },
    async press(_ctx, suggestion, button): Promise<Pressed> {
      const { id, isUpdate, text, title, reason, merge } = suggestion.payload as { id: string; isUpdate: boolean; text: string; title: string; reason: string; merge?: boolean };
      if (button === 'deny') return { state: 'dismissed', line: `Did not propose “${title}”` };
      if (button === 'never') {
        await deps.never();
        return { state: 'dismissed', line: `Did not propose “${title}”, and won’t ask again (Settings → Workflow → Knowledge base)` };
      }
      if (button !== 'open') throw new Error(`A knowledge suggestion has no button "${button}".`);
      let unsure = false;
      // The card settles at once: the fetch, the push and the host take longer than another computer's call waits, and a
      // refusal thrown then reached nobody. Why it failed is said on the card, which opens again to be answered.
      return {
        state: 'answered',
        line: `Opening a pull request for “${title}”…`,
        after: {
          run: async () => {
            try {
              const opened = await deps.open(id, isUpdate, text, reason);
              const { url } = opened;
              if (merge !== true) return { line: `Opened a pull request for “${title}”`, link: url };
              return {
                line: `Opened a pull request for “${title}”, merging it once the host says it is ready`,
                link: url,
                after: {
                  run: async () => {
                    try {
                      await deps.merge(id, opened);
                    } catch (error) {
                      if (!(error instanceof MergedOtherwise)) throw error;
                      return `Opened a pull request for “${title}”: ${error.message} Look there for what was added`;
                    }
                    return `Added “${title}”: its pull request was opened and merged`;
                  },
                  failed: (why) => `Opened a pull request for “${title}”, not merged: ${why}`,
                },
              };
            } catch (error) {
              // Not a passing failure to try again: the text on this card would overwrite whatever that request adds once
              // it is merged. The card closes and says where the other request is; a corrected proposal may follow.
              unsure = error instanceof MaybeProposed;
              if (!(error instanceof AlreadyProposed)) throw error;
              return error.url
                ? { state: 'expired', line: `Did not propose “${title}”: a pull request for this entry is already open. Add to it, or ask for a fresh proposal once it is merged or closed`, link: error.url }
                : { state: 'expired', line: `Did not propose “${title}”: the branch ${error.branch} is already on the knowledge base’s remote, with no open pull request found. Delete it if its request is finished, then ask for a fresh proposal` };
            }
          },
          failed: (why) => ({ reopen: unsure ? `The pull request may or may not have been opened: ${why}. Answer again: one that was opened is found, not opened twice` : `The pull request was not opened: ${why}` }),
        },
      };
    },
  };
}
