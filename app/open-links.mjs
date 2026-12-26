// Kestrel's own addresses, `kestrel://open/…`, handed to the app by the system: a link in a chat opens a page of Kestrel
// Connect, and that page opens one of these (docs/designs/kestrel-artifacts.md, section 22). On macOS they arrive as an
// open-url event, on a cold launch before the window; on Windows and Linux on the command line, at launch or handed over
// by a second launch. Any web page can send one, so nothing is done with it here: it waits for the page, which opens only
// what it recognizes (ui/src/artifacts/openedLinks.ts). Kept free of Electron for tests.

export const LINK_SCHEME = 'kestrel';
const PREFIX = `${LINK_SCHEME}://open/`;
/** Longer than any address Kestrel makes. */
const LINK_MAX = 200;

/** Whether an address is one of Kestrel's own to open. */
export const isAppLink = (value) => typeof value === 'string' && value.length <= LINK_MAX && value.startsWith(PREFIX);

/** The one named last on a command line, or null. */
export const linkInArgs = (argv) => argv.slice(1).filter(isAppLink).at(-1) ?? null;

/** The link waiting for the page: a newer one replaces it, since only one can be in front. `take` hands it over once. */
export function createLinkSlot() {
  let waiting = null;
  return {
    /** Whether it was one to keep. */
    put(link) {
      if (!isAppLink(link)) return false;
      waiting = link;
      return true;
    },
    take() {
      const taken = waiting;
      waiting = null;
      return taken;
    },
  };
}
