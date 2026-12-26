// The first kind of optional action: tag this session with the ticket, release or feature it is
// about. Grounding and the not-annoying rules are in tag-policy.ts; the user's standing answers in
// shared/tag-rules.ts. Buttons: Tag · Always tag sessions with {Source} tickets · Not right now ·
// Don't ask again. The card also offers a few existing tags and takes typed ones (`picks`): Tag and
// Always add whatever the user chose, and with no choice sent (a phone) the suggested tag. Only the session
// at the top of a delegate tree is asked about; what is added to it is added to the sessions under it too.
import type { SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { childLinkOf, suggestionsIn, type Suggestion } from '@kestrel/agent-contract/core';
import { alwaysLabel, cleanSource, isRuleValue, isTagCategory, kindLabel, ruleFor, ruleKey, type RuleValue, type TagCategory } from '@kestrel/navigation';
import { offeredTags, pickedTags, sessionTexts } from '@kestrel/navigation';
import { hasTag, mostUsedTags } from '@kestrel/session-tags';
import { Refused } from '../workspace.ts';
import type { KindContext, Pressed, Proposal, SuggestionKind } from './registry.ts';
import { groundTag, parseTagProposal, tagVerdict, type TagProposal } from './tag-policy.ts';

export const TAG_BUTTONS = { tag: 'tag', always: 'always', notNow: 'not-now', never: 'never' } as const;
export const DISMISSED_LINE = 'Tag suggestion dismissed';

interface TagPayload {
  tag: string;
  category: TagCategory;
  source: string | null;
}

function payloadOf(s: Suggestion): TagPayload {
  const { tag, category, source } = s.payload;
  if (typeof tag !== 'string' || !isTagCategory(category)) throw new Error('This tag suggestion is damaged.');
  return { tag, category, source: cleanSource(source) };
}

/** Where a new tag may be named: the user's messages, the title, the branch. */
const textsOf = (session: SessionView, ctx: KindContext): string[] => sessionTexts(session, ctx.messages);

function parentTags(state: WorkspaceState, sessionId: string): readonly string[] {
  const parentId = state.links.find((l) => l.childId === sessionId)?.parentId;
  return [...state.sessions, ...state.archived.sessions].find((s) => s.id === parentId)?.tags ?? [];
}

function draftFor(p: TagProposal, tag: string, offered: string[]): Extract<Proposal, { type: 'show' }>['draft'] {
  return {
    title: `Tag this session ${tag}?`,
    ...(p.reason ? { reason: p.reason } : {}),
    picks: { of: 'tag', chosen: [tag], offered, buttons: [TAG_BUTTONS.tag, TAG_BUTTONS.always] },
    payload: { tag, category: p.category, source: p.source },
    buttons: [
      { id: TAG_BUTTONS.tag, label: 'Tag', primary: true },
      { id: TAG_BUTTONS.always, label: alwaysLabel(p.category, p.source), options: true },
      { id: TAG_BUTTONS.notNow, label: 'Not right now' },
      { id: TAG_BUTTONS.never, label: "Don't ask again", options: true },
    ],
  };
}

async function propose(ctx: KindContext, raw: Record<string, unknown>): Promise<Proposal> {
  const p = parseTagProposal(raw);
  if (!('tag' in p)) return { type: 'refuse', reason: p.reason };
  const state = await ctx.workspace.state();
  const session = state.sessions.find((s) => s.id === ctx.sessionId);
  if (!session) return { type: 'refuse', reason: 'This session is not in the workspace (archived or deleted).' };
  const texts = textsOf(session, ctx);
  const grounded = groundTag(p.tag, { existingTags: mostUsedTags(state.sessions), texts });
  if ('refused' in grounded) return { type: 'refuse', reason: grounded.refused };
  const tagged = { ...p, tag: grounded.tag };
  const earlier = suggestionsIn(ctx.messages).filter((s) => s.kind === 'tag');
  const verdict = tagVerdict(tagged, { prefs: await ctx.prefs.tags(), sessionTags: session.tags, parentTags: parentTags(state, ctx.sessionId), isChild: childLinkOf(ctx.sessionId, state.links) !== undefined, earlier });
  if (verdict.type === 'refuse' || verdict.type === 'skip') return verdict;
  const offered = offeredTags({ suggested: grounded.tag, sessionTags: session.tags, sessions: state.sessions, texts });
  return { type: 'show', draft: draftFor(tagged, grounded.tag, offered), ...(verdict.type === 'auto' ? { apply: TAG_BUTTONS.tag } : {}) };
}

/**
 * Adds the tags the user chose on the card, or the suggested one when the answer chose none (a phone,
 * a standing rule), to the session and the sessions under it. What was asked for, and Undo's part: which of them the
 * session did not have yet, and per tag the sessions under it that did not.
 */
async function addTags(ctx: KindContext, p: TagPayload, picks: readonly string[] | undefined): Promise<{ line: string; undo: { tags: string[]; under?: Record<string, string[]> } }> {
  const sessions = (await ctx.workspace.state()).sessions;
  const picked = picks ? pickedTags(picks, mostUsedTags(sessions)) : { tags: [p.tag] };
  if ('reason' in picked) throw new Refused(picked.reason);
  const before = sessions.find((s) => s.id === ctx.sessionId)?.tags ?? [];
  for (const tag of picked.tags) await ctx.workspace.tagSession(ctx.sessionId, tag);
  const under: Record<string, string[]> = {};
  for (const tag of picked.tags) {
    const ids = await ctx.workspace.tagSessionsUnder(ctx.sessionId, tag);
    if (ids.length > 0) under[tag] = ids;
  }
  const count = new Set(Object.values(under).flat()).size;
  return {
    line: `Tagged ${picked.tags.join(', ')}${count > 0 ? `, with ${count} ${count === 1 ? 'session' : 'sessions'} under it` : ''}`,
    undo: { tags: picked.tags.filter((tag) => !hasTag(before, tag)), ...(count > 0 ? { under } : {}) },
  };
}

async function setRule(ctx: KindContext, p: TagPayload, value: RuleValue): Promise<RuleValue> {
  const previous = ruleFor(await ctx.prefs.tags(), p.category, p.source);
  await ctx.prefs.setTagRule(ruleKey(p.category, p.source), value, p.source);
  return previous;
}

async function press(ctx: KindContext, s: Suggestion, button: string, picks?: readonly string[]): Promise<Pressed> {
  const p = payloadOf(s);
  const kind = kindLabel(p.category, p.source).toLowerCase();
  switch (button) {
    case TAG_BUTTONS.tag: {
      return { state: 'answered', ...(await addTags(ctx, p, picks)) };
    }
    case TAG_BUTTONS.always: {
      // The tags first: a refused choice must not leave the rule changed.
      const { line, undo } = await addTags(ctx, p, picks);
      const rule = await setRule(ctx, p, 'always');
      return { state: 'answered', line: `${line} · always for ${kind}`, undo: { ...undo, rule } };
    }
    case TAG_BUTTONS.never:
      return { state: 'answered', line: `Tag suggestions for ${kind} turned off`, undo: { rule: await setRule(ctx, p, 'never') } };
    case TAG_BUTTONS.notNow:
      return { state: 'dismissed', line: DISMISSED_LINE };
    default:
      throw new Error(`A tag suggestion has no button "${button}".`);
  }
}

async function undo(ctx: KindContext, s: Suggestion): Promise<string> {
  const p = payloadOf(s);
  const parts: string[] = [];
  // `removeTag` is how an answer stored before the card took several tags says it added the suggested one.
  const added = Array.isArray(s.undo?.tags) ? s.undo.tags.filter((t): t is string => typeof t === 'string') : s.undo?.removeTag === true ? [p.tag] : [];
  for (const tag of added) await ctx.workspace.untagSession(ctx.sessionId, tag);
  const under = Object.entries((s.undo?.under ?? {}) as Record<string, string[]>);
  for (const [tag, ids] of under) await ctx.workspace.untagSessions(ids, tag);
  const off = [...new Set([...added, ...under.map(([tag]) => tag)])];
  if (off.length) parts.push(`Untagged ${off.join(', ')}`);
  if (isRuleValue(s.undo?.rule)) {
    await ctx.prefs.setTagRule(ruleKey(p.category, p.source), s.undo.rule, p.source);
    parts.push(`${kindLabel(p.category, p.source)} back to ${s.undo.rule === 'ask' ? 'asking' : s.undo.rule}`);
  }
  return parts.join(' · ') || `Tag suggestion for ${p.tag} undone`;
}

export const tagKind: SuggestionKind = { kind: 'tag', dismiss: TAG_BUTTONS.notNow, propose, press, undo };
