// Continuing an imported claude.ai chat (docs/designs/import.md, section 8, "Continuing one"; issue 94).
// There is no agent transcript to fork, so the first message the user sends in the chat starts a NEW
// session, as the New session box would: in the chat's project or in none, with the agent, model and mode
// the message carries (else what that box starts the agent with), never Bypass. The old conversation goes
// with it as one attached file Kestrel writes from the stored conversation (shared/chat-transcript.ts), and
// the agent is told what the file is. The two are linked as a `handoff`: siblings, the chat finished and
// kept as history, its box saying where the conversation went on. Reached from `reply` only, so the window,
// a phone and another desktop share this one path.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DraftRefs } from '../attachments/store.ts';
import { AGENT_LABEL, type Agent, type ChatMessage, type ImportedCard, type Session, type SessionSettings } from '@kestrel/agent-contract/model';
import { carriedFileName, carriedForAgent, chatMarkdown, CARRIED_CHAT_MAX } from '../shared/chat-transcript.ts';
import { chatWentOnRefusal } from '@kestrel/agent-host/shared/imported-sessions';
import { remoteStartPermission } from '@kestrel/agent-contract/shared/permissions';
import { Refused } from '../workspace.ts';
import { startSession, type BringUpHost } from './bring-up.ts';
import { newSessionSettings } from './continue-import.ts';

/** Carryings on under way, per runtime (its `records`): a second message waits for the first's, then is refused. */
const underWay = new WeakMap<object, Map<string, Promise<Session>>>();

/** What the message that carries a chat on brings besides its text. */
export interface CarryChat {
  /** The agent chosen in the box; the chat's own (`claude`) when absent. */
  agent?: Agent;
  /** Model, effort, fast mode and mode chosen in the box. */
  asked: Partial<SessionSettings>;
  /** The user's own files on the message. */
  draft?: DraftRefs | null;
}

/** The session an imported chat went on in, if it did: the other end of its `handoff` link. */
export async function wentOnIn(host: Pick<BringUpHost, 'workspace'>, chatId: string): Promise<Session | null> {
  const state = await host.workspace.state();
  const link = state.links.find((l) => l.parentId === chatId && l.kind === 'handoff');
  return link ? (state.sessions.find((s) => s.id === link.childId) ?? state.archived.sessions.find((s) => s.id === link.childId) ?? null) : null;
}

/** The chat's first message: a new session carrying it on, started and linked. Refused with the reason, leaving the chat as it was. */
export function continueChat(host: BringUpHost, chat: Session, text: string, carry: CarryChat): Promise<Session> {
  let held = underWay.get(host.records);
  if (!held) underWay.set(host.records, (held = new Map()));
  const running = held.get(chat.id);
  if (running) {
    // The first message carried it on; this one goes nowhere, and says where to write.
    return running.then((to) => {
      throw new Refused(chatWentOnRefusal(chat.title, to.title));
    });
  }
  const work = carryOn(host, chat, text, carry).finally(() => held.delete(chat.id));
  held.set(chat.id, work);
  return work;
}

async function carryOn(host: BringUpHost, chat: Session, text: string, carry: CarryChat): Promise<Session> {
  const from = chat.importedFrom;
  if (!from) throw new Refused(`“${chat.title}” was not imported.`);
  if (from.continuedAt !== undefined) throw new Refused(chatWentOnRefusal(chat.title, (await wentOnIn(host, chat.id))?.title ?? null));
  const stored = await host.workspace.storedDetail(chat.id);
  if (!stored) throw new Refused(`“${chat.title}” has no imported conversation to carry on.`);
  const agent = carry.agent ?? chat.agent;
  const adapter = host.adapters[agent];
  if (!adapter) throw new Refused(`${AGENT_LABEL[agent]} is not available in Kestrel. Pick another agent.`);
  // Not installed, not signed in: the reason it gives anywhere.
  const answer = adapter.availability ? await adapter.availability() : { available: true };
  if (!answer.available) throw new Refused(answer.reason ?? `${AGENT_LABEL[agent]} cannot start a session on this computer now.`);

  // The earlier conversation, as one file: from the stored conversation, its pasted text read from the chat's own files.
  const pasted = (m: ChatMessage, i: number): string | null => {
    const a = m.attachments?.[i];
    const file = a && a.mediaType.startsWith('text/') ? host.attachments.file(chat.id, a.id) : null;
    return file ? readFileSync(file.path, 'utf8') : null;
  };
  const { text: markdown, cut } = chatMarkdown({ title: chat.title, createdAt: chat.createdAt, updatedAt: chat.lastActivityAt ?? chat.updatedAt }, stored.messages, CARRIED_CHAT_MAX, pasted);
  const fileName = carriedFileName(chat.title);
  const draftId = carry.draft?.draftId ?? `carry-${randomUUID()}`;
  const file = host.attachments.saveDraft(draftId, { name: fileName, mediaType: 'text/markdown' }, Buffer.from(markdown, 'utf8'));
  const draft: DraftRefs = { draftId, ids: [file.id, ...(carry.draft?.ids ?? [])] };

  const card = stored.messages.findLast((m) => m.imported)?.imported;
  const imported: ImportedCard = { origin: from.origin, importedAt: from.at, startedAt: chat.createdAt, carriesOn: { sessionId: chat.id, title: chat.title }, ...(card?.notCarried ? { notCarried: card.notCarried } : {}), ...(cut > 0 ? { cutMessages: cut } : {}) };
  const settings = await newSessionSettings(host, agent, chat.startedIn !== null);
  const asked = carry.asked;
  let session: Session;
  try {
    session = await startSession(host, {
      agent,
      projectId: chat.startedIn,
      folderId: chat.startedFolderId,
      prompt: text,
      model: asked.model ?? settings.model,
      // As a new session would start, never Bypass; with no project it reads only.
      permission: chat.startedIn ? remoteStartPermission(asked.permission ?? settings.permission) : 'readonly',
      ...((asked.effort ?? settings.effort) ? { effort: asked.effort ?? settings.effort } : {}),
      ...((asked.fast ?? settings.fast) !== undefined ? { fast: asked.fast ?? settings.fast } : {}),
      modelChosen: asked.model !== undefined,
      title: chat.title,
      draft,
      byUser: true,
      context: carriedForAgent(fileName, chat.title),
      before: [{ type: 'card', id: 'imported', imported }],
    });
  } catch (error) {
    host.attachments.removeDraftFile(draftId, file.id);
    throw error;
  }
  // Linked as a handoff, and the chat finished, with the card that says where it went on.
  await host.workspace.markChatHandedOff(chat.id, { sessionId: session.id, card: { id: `started-${session.id}`, author: 'agent', time: '', text: '', started: { sessionId: session.id, kind: 'handoff' } } });
  return session;
}
