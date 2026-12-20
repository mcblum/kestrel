// The agent tools across computers in the funnel (@kestrel/held; Matt, 2026-12-20: one account, one view): what
// ask_session, send_note, wait_for, take_back_messages, a review asked for by naming a session, fold_session and a
// worker's turn check do on the computer that holds the session, whether the session is here or the request came from
// another computer, and nothing else carries them. A report, a fold's release and the pictures of a start or report
// are asked of a named computer (`by: AT`), which is their holder by being asked. Each handler checks the session is
// held here and shown over Kestrel Connect, and the computer that asked where a relation is the asker's own (`from`).
import type { Session } from '@kestrel/agent-contract/model';
import { Refused } from '@kestrel/agent-contract/refused';
import { ASIDE_FROM_SESSIONS } from '@kestrel/agent-contract/shared/connect-ops';
import type { HeldFunnel } from '@kestrel/held';
import type { LessonFacts } from '../agent-book/learn.ts';
import { shownOverConnect } from '../shared/connect-visibility.ts';
import type { Delegation } from '../delegation.ts';

/** What the agent tools' operations need on the computer that holds the session. */
export interface DelegateOpsDeps {
  /** A session of this computer, archived ones too; undefined for none. */
  session(id: string): Promise<Session | undefined>;
  /** Whether a project is kept off Kestrel Connect here. */
  projectKeptOff(projectId: string | null): boolean;
  delegation: Pick<Delegation, 'askFrom' | 'noteFrom' | 'waitFrom' | 'reviewFrom' | 'reportFromElsewhere' | 'foldFrom' | 'refold' | 'detachFold' | 'controls'>;
  /** A fold's release on this computer's side (workspace.ts `releaseRemoteFold`). */
  releaseRemoteFold(childId: string, foldId: string, side: 'parent' | 'child', device: string): Promise<void>;
  /** A worker's check of a turn it has no live agent for (runtime.ts `checkWorkerTurn`). */
  checkWorkerTurn(session: Session): Promise<{ active: boolean }>;
  /** What taught the session's agent a lesson, for agent_learn on another computer (runtime.ts `lessonFactsHere`). */
  lessonFacts(sessionId: string): Promise<LessonFacts>;
  /** A picture or file put into a draft ahead of the start or report that claims it (attachments `saveDraft`). */
  saveDraft(draftId: string, file: { name: string; mediaType: string }, bytes: Buffer): Promise<unknown>;
}

/** The computer that asked, for an operation only another computer of the account sends. */
function asker(from: string | null, what: string): string {
  if (!from) throw new Refused(`${what} comes from a session on another computer of the account; this one is on this computer, so the tool does it here.`);
  return from;
}

/**
 * The session `id` held here and shown over Kestrel Connect, or refused with the reason. `aside`: a sidebar is refused
 * too, since another session's tool never acts on one (a desktop's window does, through the session ops).
 */
async function heldHere(deps: DelegateOpsDeps, id: string, aside = true): Promise<Session> {
  const session = await deps.session(id);
  if (!session) throw new Refused('That session is no longer in Kestrel.');
  if (!shownOverConnect(session, (p) => deps.projectKeptOff(p))) throw new Refused('That session is kept off Kestrel Connect.');
  if (aside && session.aside) throw new Refused(ASIDE_FROM_SESSIONS);
  return session;
}

/**
 * The agent tools' operations on a held session. Who may act on which session (the caller's subtree, its workstream) is
 * decided where the tool is called, over the account's view; each handler here checks again what only the holder knows.
 */
export function registerDelegateOps(held: HeldFunnel, deps: DelegateOpsDeps): void {
  const d = deps.delegation;
  held
    .handle('session.ask', async (args, from) => {
      await heldHere(deps, args.toId);
      return d.askFrom(asker(from, 'ask_session'), args);
    })
    .handle('session.note', async (args, from) => {
      await heldHere(deps, args.toId);
      return d.noteFrom(asker(from, 'send_note'), args);
    })
    .handle('session.wait', async (args, from) => {
      await heldHere(deps, args.toId);
      return d.waitFrom(asker(from, 'wait_for'), args);
    })
    .handle('session.unqueue', async (args) => {
      await heldHere(deps, args.toId);
      return d.controls.takeBackFor(args.toId, { sessionId: args.fromId, title: args.fromTitle });
    })
    .handle('session.reviewBy', async (args, from) => {
      await heldHere(deps, args.sessionId, false);
      return d.reviewFrom(asker(from, 'A review asked for by naming a session'), args);
    })
    .handle('session.fold', async (args, from) => {
      await heldHere(deps, args.toId);
      return d.foldFrom(asker(from, 'fold_session'), args);
    })
    .handle('session.refold', async (args) => {
      await heldHere(deps, args.parentId);
      await d.refold(args.parentId, args.childId, args.foldId);
      return {};
    })
    .handle('session.checkTurn', async (args) => deps.checkWorkerTurn(await heldHere(deps, args.sessionId, false)))
    .handle('session.lessonFacts', async (args, from) => {
      asker(from, 'agent_learn naming a session');
      return deps.lessonFacts((await heldHere(deps, args.sessionId, false)).id);
    })
    // Asked of a named computer: the report's recipient, the fold's other side, the draft a start or report fills.
    .handle('session.report', async (args, from) => d.reportFromElsewhere(asker(from, 'A report'), args))
    .handle('session.detachFold', async (args, from) => {
      if (args.side === 'owner') {
        await heldHere(deps, args.childId, false);
        return d.detachFold(args.childId, 'fold|' + args.foldId);
      }
      await deps.releaseRemoteFold(args.childId, args.foldId, args.side, asker(from, 'A fold\'s release'));
      return {};
    })
    .handle('session.attach', async ({ draftId, name, mediaType, data }) => {
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length === 0) throw new Refused(mediaType.startsWith('image/') ? 'That photo is empty.' : `${name} is empty.`);
      return deps.saveDraft(draftId, { name, mediaType }, bytes);
    });
}
