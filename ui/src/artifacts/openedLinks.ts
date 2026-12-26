// A kestrel:// address opened with Kestrel (app/open-links.mjs): a link in a chat, through Kestrel Connect's page
// (docs/designs/kestrel-artifacts.md, section 22). Any web page can send one, so only exactly the address of an artifact
// at a version does anything, and all it does is show that page: what it may show is what this account has.
import { appLinkTarget, isArtifactView } from '@kestrel/agent-contract/artifacts';
import { artifactViewPath } from './library.ts';
import { LIBRARY_SOURCE, readAt } from './tabChoice.ts';
import { openView } from '../route.ts';
import { call } from '../store.ts';
import { toasts } from '../toasts.ts';

export const OPENED_LINK_WORDS = {
  unknown: 'Kestrel does not recognize that link. Update Kestrel and open it again.',
  noArtifact: 'That link’s artifact is not here. It may be in another account, removed, or not synced to this computer yet.',
  noVersion: 'The version that link opens is not here: it is no longer kept, or not synced to this computer yet. The version shown is another one.',
} as const;

export async function openAppLink(link: string): Promise<void> {
  const target = appLinkTarget(link);
  if (!target) return void toasts.show(OPENED_LINK_WORDS.unknown);
  const { artifactId, versionId } = target;
  const view: unknown = await call(artifactViewPath(artifactId)).catch(() => null);
  if (!isArtifactView(view)) return void toasts.show(OPENED_LINK_WORDS.noArtifact);
  // Chosen even when it is not here yet, so the tab turns to it as soon as it arrives.
  readAt(LIBRARY_SOURCE, artifactId, versionId, false);
  openView({ kind: 'artifact', id: artifactId });
  if (!view.versions.some((v) => v.id === versionId)) toasts.show(OPENED_LINK_WORDS.noVersion);
}
