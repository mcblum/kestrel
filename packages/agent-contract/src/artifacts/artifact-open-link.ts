// A link that opens an artifact in Kestrel at one version (docs/designs/kestrel-artifacts.md, section 22). Pure.
//
// It is not a public link (artifact-links.ts): it gives nobody anything. It holds two random ids and no key, name or
// content, and only a Kestrel signed in to the account that has the artifact can show it. Chat tools make only https
// addresses clickable, so what is sent is the address of a page of Kestrel Connect (`openPage` of its `GET /config`)
// with the ids after the `#`, which a browser never sends; that page opens the app's own address, `kestrel://open/…`.
import { Refused } from '../core/refused.ts';

/** The artifact and the version a link opens. */
export interface ArtifactTarget {
  artifactId: string;
  versionId: string;
}

/** The app's own scheme, which the system hands to an installed Kestrel (app/open-links.mjs, electron-builder.config.cjs). */
export const APP_LINK_SCHEME = 'kestrel';
/** The longest page address the service may give. */
export const OPEN_PAGE_MAX = 200;

const ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TARGET = new RegExp(`^artifact/(${ID})/(${ID})$`);
const APP_LINK = new RegExp(`^${APP_LINK_SCHEME}://open/(.+?)/?$`);
const OPEN_PAGE = /^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~-]+)+$/;

const pathOf = ({ artifactId, versionId }: ArtifactTarget): string => {
  const path = `artifact/${artifactId}/${versionId}`;
  if (!TARGET.test(path)) throw new Refused('That artifact has no id a link can carry.');
  return path;
};

/** Where the service's page that opens Kestrel is, from its config; null when it has none or says something else. */
export const openPageOf = (raw: unknown): string | null => (typeof raw === 'string' && raw.length <= OPEN_PAGE_MAX && OPEN_PAGE.test(raw) ? raw : null);

/** The https address that opens an artifact in Kestrel at one version. */
export const artifactOpenUrl = (openPage: string, target: ArtifactTarget): string => `${openPage}#${pathOf(target)}`;

/** The app's own address for the same, as the service's page makes it. */
export const artifactAppLink = (target: ArtifactTarget): string => `${APP_LINK_SCHEME}://open/${pathOf(target)}`;

/** What an address handed to the app opens; null for anything but exactly such a link (any web page can send one). */
export function appLinkTarget(raw: unknown): ArtifactTarget | null {
  const path = typeof raw === 'string' && raw.length <= OPEN_PAGE_MAX ? APP_LINK.exec(raw)?.[1] : undefined;
  const found = path ? TARGET.exec(path) : null;
  return found ? { artifactId: found[1]!, versionId: found[2]! } : null;
}
