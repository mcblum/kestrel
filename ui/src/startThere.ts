// A session started on another computer of the account from the New session box (issue 52), drawn as the real
// session from the moment Enter is pressed (Matt, 2026-11-28, Option A). The window makes the session's id and sends it
// as the start id; the server lists the session under it at once (remote-start.ts, a provisional head) and that
// computer makes it with exactly that id. So the tab becomes that session at once, and its page shows the message and
// "Connecting to …" (`sentThere`) until that computer's conversation shows it.
//
// The answer is waited for here, not in the tab's component, which is gone by then:
//   - accepted under that id: nothing moves; the message stays until the conversation shows it;
//   - a computer from before answered with an id of its own: the tab follows it;
//   - refused, or not answered after the retry: the server has taken the row back, the tab is the New session tab
//     again with the reason on it and the text back in the box (or, if that tab was closed, the reason is said in the
//     stack of refusals). The same start id is kept, so a second Enter cannot start a second session there.
import { draftModelPicked, startKeyOf } from '@kestrel/agent-contract/delegation';
import type { Controls } from '@kestrel/agent-contract/sidebar';
import { draftFiles } from './components/attachments/draftStore.ts';
import { sentUntilShown } from './components/SentThere.tsx';
import { actions, drafts, reportRefusal, setSentThere, type AttachmentRefs } from './store.ts';
import { askLocalWork } from './components/StartBaseDialog.tsx';
import { tabActions } from './tabsStore.ts';

export interface StartThere {
  /** The New session tab it was typed in. */
  tabId: string;
  /** Its choices, kept so a refused start goes back to the same box. */
  controls: Controls;
  machine: { id: string; name: string };
  prompt: string;
  refs: AttachmentRefs | null;
  mode: 'ask' | 'auto';
  /** A refused or unanswered try of this draft: its id is asked again when this is the very same submission, a new one otherwise. */
  retry?: { startId: string; startKey: string };
}

export async function startThere(start: StartThere): Promise<void> {
  const { tabId, controls, machine, prompt, refs, mode } = start;
  // Its folder, that computer's preset, a session preset's starting branch and the group it goes in travel with it.
  const where = {
    ...(controls.folderId ? { folderId: controls.folderId } : {}),
    ...(controls.presetThere ? { presetId: controls.presetThere } : {}),
    ...(controls.sessionPreset && controls.startBranch ? { startBranch: controls.startBranch } : {}),
    ...(controls.groupId ? { groupId: controls.groupId } : {}),
  };
  // A model nobody picked is not sent: that computer starts what it remembers for the agent, also when Enter came
  // before its offers did and the box still showed what this computer remembers.
  const model = draftModelPicked(controls) ? controls.model : null;
  const startKey = startKeyOf({ machine: machine.id, prompt, agent: controls.agent, projectId: controls.projectId, model, mode, refs, folderId: where.folderId, presetThere: where.presetId, startBranch: where.startBranch, groupId: where.groupId });
  const startId = start.retry && start.retry.startKey === startKey ? start.retry.startId : crypto.randomUUID();
  const draftKey = `tab:${tabId}`;
  // The page of the session it will be, at once: its message, and "Connecting to …" where Thinking shows.
  setSentThere(`session:${startId}`, { text: prompt, machine: machine.name, startId, after: 0 });
  setSentThere(draftKey, null);
  tabActions.startSent(startId);
  tabActions.becomeSession(tabId, startId, null);
  const created = await actions.startThere({ machine: machine.id, prompt, agent: controls.agent, projectId: controls.projectId, ...(model !== null ? { model } : {}), permission: mode, startId, ...where, ...(refs ?? {}) }, askLocalWork);
  if (!created) {
    setSentThere(`session:${startId}`, null);
    const back = tabActions.backToNew(startId, controls);
    if (back) drafts.set(`tab:${back}`, prompt);
    return;
  }
  if ('error' in created) {
    setSentThere(`session:${startId}`, null);
    const back = tabActions.backToNew(startId, controls);
    if (!back) return reportRefusal(created.error);
    setSentThere(`tab:${back}`, { text: prompt, machine: machine.name, startId, startKey, error: created.error });
    if (!drafts.get(`tab:${back}`).trim()) drafts.set(`tab:${back}`, prompt);
    return;
  }
  if (controls.pinEdited) tabActions.rememberStartedPin(Boolean(controls.pinned));
  // The session preset it was started with, as for a session started here: the next fresh draft opens with it.
  tabActions.rememberStartedPreset(controls.sessionPreset);
  draftFiles.sent(draftKey);
  if (created.id === startId) tabActions.startAnswered(startId);
  else {
    // A computer from before made an id of its own: the page and the tab follow it.
    setSentThere(`session:${startId}`, null);
    tabActions.followStart(startId, created.id);
  }
  sentUntilShown(`session:${created.id}`, { text: prompt, machine: machine.name, after: 0 });
  if (controls.pinned) void actions.setPinned('session', created.id, true);
  // A session preset's tags, as on a session started here: the account's arrangement for one that runs there.
  if (controls.sessionPreset) for (const tag of controls.tags ?? []) void actions.addTag(created.id, tag);
}
