// Load-based routing (Settings → Workflow; docs/designs/worker-nodes.md section 19): whether work that names no computer
// goes to the least busy computer of the account that can do it. Off by default, and the account's. The words the
// switch shows are here because they are the user's consent: work for the session's own project is committed and pushed
// with no question first. Pure and browser-safe; the choice itself is the server's (load-routing/route.ts).

export interface LoadRoutingPrefs {
  on: boolean;
}

export const DEFAULT_LOAD_ROUTING: LoadRoutingPrefs = { on: false };

/** Stored or sent prefs made safe: anything that is not exactly `true` leaves it off. */
export function sanitizeLoadRouting(value: unknown): LoadRoutingPrefs {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return { on: v.on === true };
}

export const LOAD_ROUTING_PATH = '/api/load-routing';
export const LOAD_ROUTING_LABEL = 'Send work to the least busy computer';
/** Always shown under the switch, on or off: what turning it on agrees to. */
export const LOAD_ROUTING_PUSH_NOTICE =
  'While this is on, Kestrel commits a session’s changed files and pushes its branch to origin whenever its work goes to another computer. You are not asked before each push.';
/** Beside a list of computers whose order routing goes before. */
export const LOAD_ROUTING_ORDER_NOTE = 'Load-based routing is on, so the least busy of these computers is offered the run first. This order is used when their load is not known.';
