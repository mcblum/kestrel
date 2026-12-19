const kestrelToolName = (name: string) => `mcp__kestrel__${name}`;

/** Browser tools that act on a web page (open an address, click, type) rather than look at it.
 *  They are left out of `allowedTools`, so they go through the session's own permission mode:
 *  in Manual each one is an approval card; Auto's classifier decides; Bypass runs them. */
export const BROWSER_ACTIONS = ['browser_navigate', 'browser_click', 'browser_type'].map(kestrelToolName);
/** Of those, the ones that change something on a page. A read-only session never runs them. */
export const BROWSER_WRITES = ['browser_click', 'browser_type'].map(kestrelToolName);
/** Simulator tools that change something (boot, install, tap, type…): they follow the mode like the
 *  browser actions. Listing devices, screenshots and the appearance switch need no approval. */
export const SIM_ACTIONS = ['sim_boot', 'sim_launch', 'sim_tap', 'sim_swipe', 'sim_pinch', 'sim_type', 'sim_key', 'sim_button', 'sim_open_url'].map(kestrelToolName);
/** A read-only session may only look: list the devices and take screenshots. */
export const SIM_WRITES = [...SIM_ACTIONS, kestrelToolName('sim_appearance')];
export const READ_ONLY_REFUSED = [...BROWSER_WRITES, ...SIM_WRITES];
/** Plain tool names for the HTTP registry and the Claude startup check. */
export const READ_ONLY_OMITTED: readonly string[] = READ_ONLY_REFUSED.map((name) => name.replace(/^mcp__kestrel__/, ''));
