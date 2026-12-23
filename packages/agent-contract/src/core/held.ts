// Operations on an item held by one computer of the account (a session, a run, a workstream...). Matt, 2026-12-20:
// every one of them works from any computer, in the same way, through one funnel and no other path. An operation in
// the Connect list (connect-ops.ts) that acts on such an item says so with `held`: which kind of item, and which of
// its arguments names it. The server's funnel (server/src/held/) then finds the computer that holds the item and
// carries the operation out there, by the same handler whether that is this computer or another. Pure.

export const HELD_KINDS = ['session', 'run', 'workstream', 'project', 'draft', 'arrival', 'job', 'followup', 'computer'] as const;
export type HeldKind = (typeof HELD_KINDS)[number];

/**
 * What an operation acts on: the kind of item, and the argument that names it. For `computer`, an operation asked of a
 * chosen computer (a start, a set-up value, an update), `by` is `AT`: the caller names the computer to the funnel.
 */
export interface HeldBy {
  kind: HeldKind;
  by: string;
}

/** `by` of an operation asked of a computer the caller chooses (`perform(op, args, { at })`). */
export const AT = '@';

/** How a refusal names each kind. */
export const HELD_NOUN: Readonly<Record<HeldKind, string>> = {
  session: 'session',
  run: 'run',
  workstream: 'workstream',
  project: 'project',
  draft: 'draft',
  arrival: 'request',
  job: 'job',
  followup: 'followup',
  computer: 'computer',
};

/** The one refusal of a computer asked for an item it does not hold. It never passes the operation on again. */
export const notHeldHere = (kind: HeldKind): string => `That ${HELD_NOUN[kind]} is not on this computer, so it was not changed here. Try again: Kestrel asks the computer that holds it.`;

/** Asked with no connection to the account. */
export const notConnected = (kind: HeldKind): string => `This ${HELD_NOUN[kind]} is on another computer, and this computer is not connected to the account right now.`;

/** No computer of the account says it holds the item. */
export const noSuchItem = (kind: HeldKind): string => `There is no such ${HELD_NOUN[kind]} on any computer of the account that has been heard from.`;

/** The holder was asked and did not answer in time: it may have been carried out there (unknown, never a refusal). */
export const answerLate = (kind: HeldKind, machine: string): string => `${machine} did not answer in time. The change may still have been made there: look at the ${HELD_NOUN[kind]} before trying again.`;
