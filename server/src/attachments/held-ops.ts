// A draft's file sent from another device of the account (a phone's photo, a desktop's file for a reply or a start on
// this computer): kept in this computer's drafts, as the message box's own upload keeps it. Asked of this computer by
// name (`by: AT`): the computer the message will go to keeps its files.
import { Refused } from '@kestrel/agent-contract/refused';
import type { ConnectOpArgs } from '@kestrel/agent-contract/shared/connect-ops';
import type { HeldFunnel } from '@kestrel/held';
import type { AttachmentStore } from './store.ts';

function save(drafts: Pick<AttachmentStore, 'saveDraft'>, { draftId, name, mediaType, data }: ConnectOpArgs['session.attachFile']) {
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length === 0) throw new Refused(mediaType.startsWith('image/') ? 'That photo is empty.' : `${name} is empty.`);
  return Promise.resolve(drafts.saveDraft(draftId, { name, mediaType }, bytes));
}

/** Registers a draft's file sent from another device; called once, from the SessionRuntime constructor. */
export function registerAttachmentOps(held: HeldFunnel, drafts: () => Pick<AttachmentStore, 'saveDraft'>): void {
  // A photo (`session.attach`) is kept by delegate-elsewhere/held-ops.ts, with the other drafts a start or report fills.
  held.handle('session.attachFile', (args) => save(drafts(), args));
}
