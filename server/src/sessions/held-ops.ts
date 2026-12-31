// A session's operations through the funnel (held/funnel.ts; Matt, 2026-12-20: every operation on a session works from
// any computer of the account in the same way, with no other way in). Each is what the window's own route does, carried
// out on the computer that runs the session, from whichever computer or phone asked: the page's routes by their own
// function (connect/desk-session.ts `deskSessionOp`), the rest by what those routes call. Who may ask (a phone or a
// computer), a sidebar asked of by a phone and a project kept off Kestrel Connect are checked before the funnel, where
// the request arrives.
import { begun } from './prompt-answer.ts';
import { branchStateHere } from '../followups/branch-state.ts';
import { Refused } from '@kestrel/agent-contract/core';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { asCardPayload, CARD_KEPT_OFF, CARD_KIND } from '@kestrel/agent-contract/factories';
import { DESIGN_KIND, sanitizeDesignResult } from '@kestrel/agent-contract/reviews';
import { holdsKey } from '@kestrel/agent-contract/projects';
import { ownedByFollowup, pageRefusal, transcriptPage } from '@kestrel/agent-contract/sessions';
import { servedType } from '../attachments/api.ts';
import { NOT_THERE, readCardFile } from '../connect/card-files.ts';
import { scopeAction } from '../scope-of-work/routes.ts';
import { FILE_CARRY_MAX } from '../shared/remote-carry.ts';
import { shownOverConnect } from '../shared/connect-visibility.ts';
import { conversationOverConnect, phoneScopes, runKeptOff } from './over-connect.ts';
import { phoneFollowupsOf } from '../followups/over-connect.ts';
import type { ConnectOpArgs } from '@kestrel/agent-contract/connect';
import { localJobCard } from '@kestrel/agent-contract/core';
import { draftRefs } from '../attachments/api.ts';
import { deskSessionOp, type DeskSessionOp } from '../connect/desk-session.ts';
import { landingRoute } from '../landing-api.ts';
import { setAutopilot } from '../pull-requests/autopilot-api.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { SessionRoute } from '../session-routes.ts';
import { isSetupRunTool, SETUP_AT_DESK } from '@kestrel/setup';
import type { Workspace } from '../workspace.ts';
import type { FindHolder, HeldFunnel } from '@kestrel/held';

//
// Where a session is held, as the funnel finds it (held/funnel.ts; Matt, 2026-12-20: every operation on a session works
// from any computer of the account in the same way). A session is held here when this computer runs it, live or
// archived. Otherwise it is held by the computer the account says runs it: the computer this one started it on or was
// started from (the delegate-elsewhere record, which knows it before its head is published), else the computer whose
// published head runs it. Null only when no computer of the account has published it and no link names it.
export interface SessionHoldersDeps {
  workspace: Pick<Workspace, 'state'> & Partial<Pick<Workspace, 'view' | 'elsewhere'>>;
  /** The computer that runs a session this one has neither drawn nor linked (the agent tools' `whereRuns`), when known. */
  runsOn?: (id: string) => Promise<string | null>;
}

/** How a session's holder is found: the one rule every session operation of the funnel uses. */
export function sessionHolder(deps: SessionHoldersDeps): FindHolder {
  return async (id) => {
    const state = await deps.workspace.state();
    // Drawn here from another computer's published head: that computer runs it.
    const own = state.sessions.find((s) => s.id === id) ?? state.archived?.sessions.find((s) => s.id === id);
    if (own) return own.runsOn ? { here: false, machine: own.runsOn } : { here: true };
    const [view, record] = await Promise.all([deps.workspace.view?.(), deps.workspace.elsewhere?.()]);
    const linked = record?.children.find((c) => c.childId === id)?.machine ?? record?.parents.find((p) => p.parentId === id)?.machine ?? null;
    const head = view?.sessions.find((s) => s.id === id) ?? view?.archived.sessions.find((s) => s.id === id);
    const runsOn = linked?.id ?? head?.runsOn ?? (deps.runsOn ? await deps.runsOn(id) : null);
    return runsOn ? { here: false, machine: runsOn } : null;
  };
}

/** Registers the one rule for finding a session's holder (`sessionHolder`); `registerSessionOps` calls it. */
export function registerSessionHolders(held: HeldFunnel, workspace: SessionHoldersDeps['workspace'], runsOn?: SessionHoldersDeps['runsOn']): void {
  held.holdersOf('session', sessionHolder({ workspace, ...(runsOn ? { runsOn } : {}) }));
}

export interface SessionOpsDeps {
  runtime: SessionRuntime;
  workspace: Workspace;
  /** The session page's routes (session-routes.ts), attached once the server has built them; null until then. */
  route: () => SessionRoute | null;
  /** How a refusal names this computer. */
  here: () => string;
  /** The computer that runs a session neither drawn nor linked here (`sessionHolder`). */
  runsOn?: SessionHoldersDeps['runsOn'];
}

/** The session must be one of this computer's, live or archived: the funnel found it here, and it may be gone since. */
async function sessionHere(workspace: Pick<Workspace, 'state'>, sessionId: string): Promise<void> {
  const state = await workspace.state();
  if (!state.sessions.some((s) => s.id === sessionId) && !state.archived.sessions.some((s) => s.id === sessionId)) throw new Refused('That session is no longer in Kestrel.');
}

/** A card's answer, as the conversation's card takes it: only while it waits, only one of its choices. */
async function answerCard(deps: SessionOpsDeps, { sessionId, requestId, optionId, text, answers, confirmed, cancelled }: ConnectOpArgs['session.answer']) {
  const detail = await deps.workspace.detail(sessionId);
  if (!detail) throw new Refused('That session is no longer in Kestrel.');
  const messages = (deps.runtime.overlay(sessionId)?.messages ?? detail.messages).filter((message) => !localJobCard(message.suggestion));
  const card = messages.find((m) => m.input?.id === requestId)?.input;
  // A Next step card (a message with `next`) is cancelled by its id, as the window's x does.
  if (!card && cancelled && messages.some((m) => m.id === requestId && m.next)) {
    await deps.runtime.answer(sessionId, requestId, { cancelled: true });
    return { answered: true };
  }
  if (!card || card.resolved) throw new Refused('That card is no longer waiting for an answer.');
  // A set-up command runs on this computer only on the word of the person at it (onboarding.md 18.14).
  if (isSetupRunTool(card.tool)) throw new Refused(SETUP_AT_DESK);
  if (optionId !== undefined && !card.options.some((o) => o.id === optionId)) throw new Refused('That is not one of the card\'s choices.');
  await deps.runtime.answer(sessionId, requestId, { ...(optionId !== undefined ? { optionId } : {}), ...(text !== undefined ? { text } : {}), ...(answers ? { answers } : {}), ...(confirmed === true ? { confirmed: true } : {}), ...(cancelled === true ? { cancelled: true } : {}) });
  return { answered: true };
}

/** A message, with the model, effort, fast mode and mode that ride on it (never Bypass: refused by the list), as the window's reply. */
async function reply(deps: SessionOpsDeps, { sessionId, text, draftId, attachments, model, permission, effort, fast, agent, confirmUsage, relay, relayId }: ConnectOpArgs['session.reply']) {
  await sessionHere(deps.workspace, sessionId);
  // A design card's note from the computer its card is on: the user's words, carried as a pass (design-reviews.ts).
  if (relay) return { outcome: await deps.runtime.relayDesignNote(sessionId, text, relayId) };
  const settings = { ...(model !== undefined ? { model: model.slice(0, 80) } : {}), ...(permission !== undefined ? { permission } : {}), ...(effort !== undefined ? { effort } : {}), ...(fast !== undefined ? { fast } : {}) };
  // Only the holder can activate a guide, after the sender explicitly confirms usage.
  return { outcome: await deps.runtime.reply(sessionId, text, settings, { draft: draftRefs({ draftId, attachments }), ...(agent ? { agent } : {}), ...(confirmUsage === true ? { confirmUsage } : {}) }) };
}

/** A worktree discarded, or what discarding it would lose, by the route's own function (landing-api.ts). */
async function landing(deps: SessionOpsDeps, sessionId: string, action: 'discard' | 'discard-preview', body: Record<string, unknown> = {}) {
  const answer = await landingRoute(['api', 'sessions', sessionId, action], 'POST', async () => body, deps.runtime);
  if (!answer) throw new Refused('That is not something a worktree can do.');
  if (answer.status >= 400) throw new Refused(String((answer.body as { error?: unknown } | undefined)?.error ?? 'The worktree could not be discarded.'));
  return answer.body ?? {};
}

/** Registers how sessions are found and what each session operation does on the computer that runs them. Called once, from the SessionRuntime constructor. */
export function registerSessionOps(held: HeldFunnel, deps: SessionOpsDeps): void {
  registerSessionHolders(held, deps.workspace, deps.runsOn);
  // The session page's routes, by their own function; archiving and tagging are the account's arrangement and are not among them.
  const page = (op: DeskSessionOp, args: unknown) => deskSessionOp({ op, args } as never, deps.route(), deps.runtime, deps.here());
  const over = () => ({ workspace: deps.workspace, runtime: deps.runtime, keptOff: deps.runtime.connectKeptOff });
  /** The Scope of Work's column, by the route's own function; the answer names only what the change names, and the scopes as shared. */
  const scope = async (sessionId: string, action: 'move' | 'remove' | 'restore' | 'out-of-scope', args: object) => {
    await sessionHere(deps.workspace, sessionId);
    const book = deps.workspace.scopes;
    const answer = await deps.runtime.scopeReceipt(sessionId, async () => action === 'out-of-scope'
      ? { lines: await book.phoneOutOfScope(sessionId, (args as { lines?: unknown }).lines, (args as { rev?: unknown }).rev) }
      : await scopeAction(book, sessionId, action, args as Record<string, unknown>));
    const [state, view] = await Promise.all([deps.workspace.state(), book.view()]);
    const own = action === 'move' ? {} : (answer as Record<string, unknown>);
    const named = Object.fromEntries(Object.entries(own)
      .filter(([k, v]) => ['removed', 'restored', 'lines'].includes(k) && Array.isArray(v))
      .map(([k, v]) => [k, (v as unknown[]).filter((x) => typeof x === 'string' && !holdsKey(x))]));
    return { ...named, scopes: phoneScopes(state, view, deps.runtime.connectKeptOff) };
  };
  /** A suggestion card's x or Undo, as the suggestion route does them: never a local job's card, nor a Factory Card about a run kept off. */
  const suggestion = async (sessionId: string, suggestionId: string, act: (suggestions: SessionRuntime['suggestions']) => Promise<unknown>) => {
    await sessionHere(deps.workspace, sessionId);
    const card = (await deps.runtime.suggestions.cardsIn(sessionId)).find((c) => c.id === suggestionId);
    if (card && localJobCard(card)) throw new Refused('This job card stays on this computer.');
    const payload = card?.kind === CARD_KIND ? asCardPayload(card.payload) : null;
    if (payload && (await runKeptOff(over(), payload.runId))) throw new Refused(CARD_KEPT_OFF);
    return { suggestion: await act(deps.runtime.suggestions) };
  };
  /** One screenshot of an open or answered design card, from the designer's folder or the attachment it was carried as. */
  const designShot = async ({ sessionId, suggestionId, index }: ConnectOpArgs['design.shotRead']) => {
    await sessionHere(deps.workspace, sessionId);
    const card = (await deps.runtime.suggestions.cardsIn(sessionId)).find((c) => c.id === suggestionId);
    if (!card || card.kind !== DESIGN_KIND) throw new Refused('That design card is no longer in this conversation.');
    if (card.state !== 'open' && card.state !== 'answered') throw new Refused('That design card was put away, so its screenshots are not shown.');
    const shot = sanitizeDesignResult(card.payload)?.shots[index];
    if (!shot) throw new Refused('That design card has no screenshot there.');
    const attachments = deps.runtime.attachments;
    if (shot.kind === 'attachment') {
      const stored = attachments.file(shot.sessionId, shot.ref);
      if (!stored) throw new Refused(NOT_THERE);
      return readCardFile(stored.path, shot.name, [attachments.sessionDir(shot.sessionId)]);
    }
    const state = await deps.workspace.state();
    const designer = state.sessions.find((s) => s.id === shot.sessionId) ?? state.archived.sessions.find((s) => s.id === shot.sessionId);
    if (designer && !shownOverConnect(designer, deps.runtime.connectKeptOff ?? undefined)) throw new Refused('That session is kept off Kestrel Connect.');
    const directory = designer ? await deps.runtime.directoryOf(designer.id) : null;
    const roots = !designer || !directory ? [] : isAbsolute(shot.ref) ? [directory, attachments.sessionDir(designer.id)] : [directory];
    return readCardFile(shot.ref, shot.name, roots);
  };
  held
    .handle('session.snapshot', (args) => page('session.snapshot', args))
    .handle('session.details', (args) => page('session.details', args))
    .handle('session.context', (args) => page('session.context', args))
    .handle('session.files', (args) => page('session.files', args))
    .handle('session.file', (args) => page('session.file', args))
    .handle('session.document', (args) => page('session.document', args))
    .handle('session.documentPlace', (args) => page('session.documentPlace', args))
    .handle('session.raw', (args) => page('session.raw', args))
    .handle('session.fileCopy', (args) => page('session.fileCopy', args))
    .handle('session.delete', (args) => page('session.delete', args))
    .handle('session.role', (args) => page('session.role', args))
    .handle('session.stopReview', (args) => page('session.stopReview', args))
    .handle('pr.cancelWorkflow', (args) => page('pr.cancelWorkflow', args))
    .handle('pr.startWorkflow', (args) => page('pr.startWorkflow', args))
    .handle('pr.resumeWorkflow', (args) => page('pr.resumeWorkflow', args))
    .handle('pr.skipCheck', (args) => page('pr.skipCheck', args))
    .handle('pr.skipWorkflow', (args) => page('pr.skipWorkflow', args))
    .handle('session.reviewOf', (args) => page('session.reviewOf', args))
    .handle('session.review', (args) => page('session.review', args))
    .handle('session.fork', (args) => page('session.fork', args))
    .handle('session.followup', (args) => page('session.followup', args))
    // A sidebar of this session, from a desktop of the account, as the window's own route makes it (asides.ts): its
    // head is published with its parent's, so that desktop draws it in its pane and uses it as any session here.
    // The answer names the one it replaced, if any (made again with another agent), so the asker drops that one only.
    .handle('session.aside', async ({ sessionId, at, key, subject, agent }) => {
      await sessionHere(deps.workspace, sessionId);
      const which = key || `point:${at}`;
      // A followup's own sidebar, made again with another agent, is asked for by its own id.
      const before = (await deps.workspace.state()).sessions.find((s) => s.aside && ((s.aside.sessionId === sessionId && s.aside.key === which) || (s.id === sessionId && ownedByFollowup(s.aside))))?.id;
      const session = await deps.runtime.asides.open(sessionId, { at, ...(key !== undefined ? { key } : {}), subject: subject ?? null, ...(agent ? { agent } : {}) });
      return { session, ...(before && before !== session.id ? { replaced: before } : {}) };
    })
    .handle('queue.send', (args) => page('queue.send', args))
    .handle('queue.remove', (args) => page('queue.remove', args))
    .handle('background.stop', (args) => page('background.stop', args))
    .handle('command.output', (args) => page('command.output', args))
    .handle('command.retry', (args) => page('command.retry', args))
    .handle('command.stop', (args) => page('command.stop', args))
    .handle('pr.prepare', (args) => page('pr.prepare', args))
    .handle('pr.create', (args) => page('pr.create', args))
    .handle('pr.mergePreview', (args) => page('pr.mergePreview', args))
    .handle('pr.merge', (args) => page('pr.merge', args))
    .handle('session.stop', async (args, from) => {
      await sessionHere(deps.workspace, args.sessionId);
      // stop_session from another session: the line in its conversation says who and why (Delegation.stopFor).
      // Its agent is told the turn ended and hears no more of it, so that is waited for, and it asks with a deadline to match.
      if (args.by) await deps.runtime.delegation.stopFor(args.sessionId, args.by, args.reason ?? '');
      else if (from === null) await deps.runtime.stop(args.sessionId);
      else await begun(deps.runtime.stop(args.sessionId), (reason) => deps.runtime.notice(args.sessionId, `The turn could not be stopped: ${reason}`, 'warning'));
      return { stopped: true };
    })
    .handle('session.compact', async (args) => {
      await sessionHere(deps.workspace, args.sessionId);
      if (args.by) await deps.runtime.delegation.controls.compactFor(args.sessionId, args.by);
      else await deps.runtime.compact(args.sessionId);
      return { compacting: true };
    })
    .handle('session.reply', (args) => reply(deps, args))
    .handle('session.answer', (args) => answerCard(deps, args))
    .handle('design.approved', async ({ sessionId, designerId, title, finalPass, comments }) => {
      await sessionHere(deps.workspace, sessionId);
      const deferred = await deps.runtime.delegation.receiveDesignApprovalFromElsewhere(sessionId, { id: designerId, title, finalPass, ...(comments ? { comments } : {}) });
      return deferred ? { deferred } : {};
    })
    .handle('review.watch', async (args) => {
      await sessionHere(deps.workspace, args.sessionId);
      await deps.runtime.reviewAutopilot.set(args.sessionId, args.on, args.cardId, args.autoApprove);
      return { on: args.on };
    })
    .handle('autopilot.set', async ({ sessionId, on, merge, watch }) => {
      await sessionHere(deps.workspace, sessionId);
      return { autopilot: await setAutopilot(deps.runtime.autopilot, sessionId, { on, ...(merge === undefined ? {} : { merge }), ...(watch === undefined ? {} : { watch }) }) };
    })
    .handle('session.read', async ({ sessionId, page }) => {
      const { messages, queue } = await conversationOverConnect(over(), sessionId);
      const refusal = pageRefusal(messages, page);
      if (refusal) throw new Refused(refusal);
      const found = transcriptPage(messages, page);
      // The page at the end carries how full the window is, by the call the window's ring makes.
      const context = 'before' in page ? {} : await deps.runtime.contextShown(sessionId);
      // And its followups as they are now, with every check and edit made on any device; a message keeps the checklist as it was offered.
      const followups = 'before' in page ? undefined : await deps.runtime.followups?.view();
      return { sessionId, ...found, messages: found.messages, ...(queue ? { queue } : {}), ...context, ...(followups ? { followups: phoneFollowupsOf(followups, sessionId) } : {}) };
    })
    .handle('scope.move', (args) => scope(args.sessionId, 'move', args))
    .handle('scope.remove', (args) => scope(args.sessionId, 'remove', args))
    .handle('scope.restore', (args) => scope(args.sessionId, 'restore', args))
    .handle('scope.outOfScope', (args) => scope(args.sessionId, 'out-of-scope', args))
    .handle('suggestion.answer', ({ sessionId, suggestionId, button, picks, toggles, text, revision, answers, phone }) =>
      suggestion(sessionId, suggestionId, (s) => s.answer(sessionId, suggestionId, button, picks, toggles, text, { ...(revision !== undefined ? { revision } : {}), ...(answers !== undefined ? { answers } : {}), phone: phone === true })))
    .handle('suggestion.dismiss', (args) => suggestion(args.sessionId, args.suggestionId, (s) => s.dismiss(args.sessionId, args.suggestionId)))
    .handle('suggestion.undo', (args) => suggestion(args.sessionId, args.suggestionId, (s) => s.undo(args.sessionId, args.suggestionId)))
    .handle('review.post', async ({ sessionId, cardId, verdict, summary, findings, withoutComment, close }) => {
      await sessionHere(deps.workspace, sessionId);
      if (close === true) return { review: deps.runtime.reviewReplies.close(sessionId, cardId) };
      const edit = { ...(verdict !== undefined ? { verdict } : {}), ...(summary !== undefined ? { summary } : {}), ...(findings !== undefined ? { findings } : {}), ...(withoutComment !== undefined ? { withoutComment } : {}) };
      return { review: await deps.runtime.reviewReplies.post(sessionId, cardId, edit) };
    })
    .handle('findings.act', async ({ sessionId, cardId, findingId, findingIds, action, text, answers, comments }) => {
      await sessionHere(deps.workspace, sessionId);
      if (action === 'close') {
        await deps.runtime.findingActions.close(sessionId, cardId);
        return { closed: true };
      }
      if (findingIds) return { findings: await deps.runtime.findingActions.fix(sessionId, cardId, findingIds, answers, comments) };
      return { finding: await deps.runtime.findingActions.act(sessionId, cardId, findingId ?? '', action, text ?? '') };
    })
    .handle('reviewEnd.act', async ({ sessionId, cardId, action, findingIds }) => {
      await sessionHere(deps.workspace, sessionId);
      return { reviewEnd: await deps.runtime.reviewEnds.act(sessionId, cardId, action, findingIds ?? []) };
    })
    // restore_session from another computer for a session the account has no head of: the user's Restore, naming who.
    .handle('session.restoreBy', async ({ sessionId, by, reason }) => {
      await deps.runtime.delegation.controls.restoreFor(sessionId, by, reason);
      return { restored: true };
    })
    // session_status on another computer naming a session that runs here: what only this computer knows of its row.
    .handle('session.statusHere', async ({ sessionId }) => {
      const [row] = await deps.runtime.delegation.statusHere({ sessionIds: [sessionId] });
      if (!row) throw new Refused('That session is no longer in Kestrel.');
      return { filesChanged: row.filesChanged, lastMessage: row.lastMessage };
    })
    .handle('session.branch', async ({ sessionId, push }) => branchStateHere(deps.workspace, deps.runtime.gitDefaults, sessionId, push === true))
    .handle('session.commands', async ({ sessionId, by, action, commandId, reason }) => {
      await sessionHere(deps.workspace, sessionId);
      return deps.runtime.delegation.controls.commandsFor(sessionId, by, { action, ...(commandId ? { commandId } : {}), ...(reason ? { reason } : {}) });
    })
    // A conversation's files: a tool's picture, an attachment, a card's file (a `send_file` card or a compaction's
    // summary) and a design card's screenshot, read where the session runs and carried here (Matt, 2026-12-20).
    .handle('media.read', async ({ sessionId, name }) => {
      const media = deps.runtime.display.mediaFile(sessionId, name);
      if (!media) throw new Refused('That picture is no longer there.');
      const bytes = await readFile(media.path);
      // As every carried file (desk-session.ts `CarriedBytes`): too large to bring over, only how large it is.
      return bytes.length > FILE_CARRY_MAX ? { type: media.type, tooLarge: bytes.length } : { type: media.type, data: bytes.toString('base64') };
    })
    .handle('attachment.read', async ({ sessionId, attachmentId }) => {
      const stored = deps.runtime.attachments.file(sessionId, attachmentId);
      if (!stored) throw new Refused('That attachment is no longer there.');
      return { type: servedType(stored.attachment), name: stored.attachment.name, data: (await readFile(stored.path)).toString('base64') };
    })
    .handle('file.read', async ({ sessionId, messageId }) => {
      await sessionHere(deps.workspace, sessionId);
      const message = (await conversationOverConnect(over(), sessionId)).messages.find((m) => m.id === messageId);
      if (!message) throw new Refused('That message is no longer in this conversation.');
      if (message.file) return readCardFile(message.file.path, message.file.name, await deps.runtime.display.cardFileRoots(sessionId));
      const summary = message.compacted?.summary;
      if (summary) return readCardFile(summary.path, summary.name, [deps.runtime.attachments.sessionDir(sessionId)]);
      throw new Refused('That message shows no file.');
    })
    .handle('design.shotRead', (args) => designShot(args))
    // Move to another project from another computer: the summary its agent writes, then the move to a project of this computer.
    .handle('session.draftSummary', async ({ sessionId, projectName }) => {
      await sessionHere(deps.workspace, sessionId);
      return { summary: await deps.runtime.delegation.draftSummary(sessionId, projectName) };
    })
    .handle('session.moveToProject', async ({ sessionId, projectId, summary }) => {
      await sessionHere(deps.workspace, sessionId);
      return deps.runtime.delegation.manualMove(sessionId, projectId, summary);
    })
    // A diff left out of the carried Changes (shared/remote-carry.ts): carried alone, while it fits a frame.
    .handle('session.diff', async ({ sessionId, path: file }) => {
      await sessionHere(deps.workspace, sessionId);
      const found = (await deps.runtime.snapshot(sessionId))?.files?.find((f) => f.path === file);
      if (!found) throw new Refused('That file is no longer among its changes.');
      if (found.diff.length > FILE_CARRY_MAX) throw new Refused(`This diff is ${Math.round(found.diff.length / 1024 / 1024)} MB, more than one message between computers carries (${FILE_CARRY_MAX / 1024 / 1024} MB).`);
      return { path: found.path, status: found.status, diff: found.diff };
    })
    .handle('session.discardPreview', (args) => landing(deps, args.sessionId, 'discard-preview'))
    .handle('session.discard', (args) => landing(deps, args.sessionId, 'discard', args.deleteBranch === undefined ? {} : { deleteBranch: args.deleteBranch }));
}
