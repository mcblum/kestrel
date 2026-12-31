// "Discuss in sidebar" on a question in a saved followup (docs/designs/followup-decisions.md, "The sidebar"): the
// read-only sidebar every point of a conversation has (asides.ts), about this one question. A question asked in a reply
// starts from that reply, on the computer its session runs on. One in a list a workflow or the user made, or whose
// session is archived, gone or cannot be copied, gets a sidebar of the followup's own, told only the question. What it is
// about is read from the saved list here, never taken from the window. A list that may not leave this computer gets one of
// the followup's own too, which stays here. It chooses, starts and changes nothing.
import { decisionAsideKey, decisionRev, decisionSubject, lacksOptions, OPTIONS_MISSING, privateAsideKey, type FollowupRow } from '@kestrel/factories';
import { Refused, type Agent, type Session, type SessionView } from '@kestrel/agent-contract/core';
import type { AsideSubject } from '@kestrel/agent-contract/sessions';
import type { Asides } from '../asides.ts';
import { BadRequest } from '../request-fields.ts';
import { ASKED_ANEW } from './edit.ts';
import type { Stays } from './stays.ts';

/** What a window asks: the question as it saw it, and the agent it would start a conversation with. */
export interface DiscussRequest {
  id: string;
  key: string;
  rev: string;
  agent?: Agent;
}

export interface DiscussDeps {
  /** The followup, and why it may not leave this computer if it may not, of one reading (stays.ts); null when it is not listed. */
  followup(id: string): Promise<{ row: FollowupRow; stays: Stays } | null>;
  /** The account's sessions as the window draws them, sidebars included. */
  sessions(): Promise<readonly SessionView[]>;
  asides: Pick<Asides, 'open' | 'openAbout'>;
  /** The agent for a sidebar with no conversation before it: the one asked for when this computer has it, else one it has. */
  agentHere(asked: Agent | undefined): Promise<Agent>;
  /** The same sidebar asked of the computer that runs the session; null when it could not be started there. */
  openThere(session: SessionView, request: { at: string; key: string; subject: AsideSubject }): Promise<Session | null>;
}

const newest = (sessions: readonly SessionView[]): SessionView | undefined =>
  [...sessions].sort((a, b) => b.createdAt - a.createdAt)[0];

async function fromReply(deps: DiscussDeps, row: FollowupRow, source: SessionView, request: { key: string; subject: AsideSubject }): Promise<Session | null> {
  const asked = { at: row.replyId ?? row.turn, ...request };
  if (source.runsOn) return deps.openThere(source, asked);
  try {
    return await deps.asides.open(source.id, asked);
  } catch (error) {
    // No worktree, no conversation or an agent that cannot copy one: the question can still be talked about.
    if (error instanceof Refused) return null;
    throw error;
  }
}

/** The sidebar about one question: the one there is, on any computer of the account, or a new one. */
export async function discussDecision(deps: DiscussDeps, asked: DiscussRequest): Promise<Session> {
  const found = await deps.followup(asked.id);
  if (!found) throw new Refused('That followup is no longer listed.');
  const { row, stays } = found;
  const item = row.items.find((i) => i.key === asked.key);
  if (!item) throw new Refused('That item was removed.');
  if (!item.decision) throw new Refused('That item asks nothing.');
  if (lacksOptions(item)) throw new Refused(OPTIONS_MISSING);
  if (asked.rev !== decisionRev(item)) throw new Refused(ASKED_ANEW);
  // Known before any sidebar is looked for or made: a reply's own travels with its session, and one made while the list
  // could be shared would take what is asked in it now to the account's other computers. So a private one has its own key.
  const shared = { key: decisionAsideKey(row.id, item), subject: decisionSubject(row, item) };
  const own = { ...shared, key: privateAsideKey(shared.key) };
  const listed = await deps.sessions();
  const isHere = (s: SessionView) => !s.runsOn && (s.aside!.stays === true || (stays === 'session' && s.aside!.sessionId === row.sessionId));
  const existing = newest(listed.filter((s) => (stays ? (s.aside?.key === own.key || s.aside?.key === shared.key) && isHere(s) : s.aside?.key === shared.key)));
  if (existing) return existing;
  const source = row.sessionId === null ? undefined : listed.find((s) => s.id === row.sessionId && !s.aside);
  // Where only its session stays here, the reply's own sidebar stays with it.
  const made = source && stays !== 'list' && !(stays && source.runsOn) ? await fromReply(deps, row, source, shared) : null;
  if (made) return made;
  return deps.asides.openAbout(row.id, { ...(stays ? own : shared), projectId: row.projectId, agent: await deps.agentHere(asked.agent ?? source?.agent), stays: stays !== null });
}

export function readDiscuss(body: Record<string, unknown>, isAgent: (value: unknown) => value is Agent): DiscussRequest {
  const { id, key, rev, agent } = body;
  if (typeof id !== 'string' || typeof key !== 'string' || typeof rev !== 'string') throw new BadRequest('Choose a question of a followup.');
  if (agent !== undefined && !isAgent(agent)) throw new BadRequest('Choose an agent Kestrel runs.');
  return { id, key, rev, ...(agent ? { agent } : {}) };
}
