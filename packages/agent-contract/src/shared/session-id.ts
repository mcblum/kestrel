// A session's id, and a session id given by another device (Matt, 2026-11-28, Option A): a start asked by
// another device of the account carries an id made there (`session.start`'s `startId`), and the session is made
// here with exactly that id, so the starting device can list it and open it before this computer answers. The id
// must be in the one shape a computer makes itself (Node's and the browser's `randomUUID`: a version 4 UUID, in
// lower case), and must not already name a session here. Both refusals are worded once, here.

/** The shape every session id is made in: `crypto.randomUUID()`. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Whether `id` is in the shape a computer of the account makes a session id in. Pure. */
export function isSessionIdShape(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID.test(id);
}

/** The refusal of a given id that is not in that shape. */
export const SESSION_ID_SHAPE_REFUSAL = 'The session id this start carries is not one Kestrel makes (a random UUID). Start it again from the New session box.';

/** The refusal of a given id that already names another session on this computer. */
export const SESSION_ID_TAKEN_REFUSAL = 'The session id this start carries already names another session on this computer. Start it again from the New session box.';
