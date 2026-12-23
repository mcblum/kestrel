// How long a request from another factory or a session (an arrival keyed `request:…`) is kept whatever its factory's
// bound: its arrival is the receipt of its key (shared/arrivals.ts `arrivalsOverBound`), and a resend of it is allowed for
// half as long (`RESEND_WINDOW_MS` in shared/factory-requests.ts). A leaf with no imports, so that both can read it
// whatever order a cycle between them is loaded in. Pure and browser-safe.

/** Two days. */
export const REQUEST_ARRIVAL_KEPT_MS = 2 * 24 * 60 * 60 * 1000;
