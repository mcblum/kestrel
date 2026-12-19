// What the user chose in an artifact's tab (docs/designs/kestrel-artifacts.md, section 10): the version read, whether
// Changes is shown, and the version compared with. Kept per account, per place it is opened (a session's strip by the
// session's id, the top strip as `library`) and per artifact, so leaving and coming back, or a reload, finds it as left.
import { saveCardSetting } from '../cardMinimized.ts';

/** The top strip's tabs: one place for every artifact opened from a library. */
export const LIBRARY_SOURCE = 'library';

export const tabKeys = (source: string, artifactId: string) => ({
  version: `artifact-version:${source}:${artifactId}`,
  changes: `artifact-changes:${source}:${artifactId}`,
  compare: `artifact-compare:${source}:${artifactId}`,
});

/** Read `versionId` (on Changes, or on its preview) the next time the tab shows. */
export function readAt(source: string, artifactId: string, versionId: string, changes: boolean): void {
  const keys = tabKeys(source, artifactId);
  saveCardSetting(keys.version, versionId);
  saveCardSetting(keys.changes, changes ? '1' : '');
  saveCardSetting(keys.compare, '');
}
