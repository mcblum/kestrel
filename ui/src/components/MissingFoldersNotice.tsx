// "Folders not found · 2 folders in Site and Shop": a card at the foot of the sidebar, in the update
// card's style, while a folder of one of this computer's projects is not on disk (GitHub issue 1). A
// click opens the first such project's Folders, where the row says Not found and offers Change
// location. Dismissed, it stays hidden until Kestrel is next opened, unless another folder goes missing.
import { useSyncExternalStore } from 'react';
import { FolderX, X } from 'lucide-react';
import { missingText } from '@kestrel/server/folder-moves';
import { useMissingFolders } from '../missingFolders.ts';
import { openProjectFolders } from '../projectNav.ts';
import { opener } from '../route.ts';

// Kept outside the card, so hiding and showing the sidebar does not bring it back; gone when Kestrel quits.
let dismissedKey: string | null = null;
const listeners = new Set<() => void>();
const dismiss = (key: string) => {
  dismissedKey = key;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const useDismissed = () => useSyncExternalStore(subscribe, () => dismissedKey);

/** Every missing folder is among those the user dismissed the notice for. */
const coveredBy = (dismissed: string | null, ids: readonly string[]) => dismissed !== null && ids.every((id) => dismissed.split('\n').includes(id));

export function MissingFoldersNotice() {
  const missing = useMissingFolders();
  const dismissed = useDismissed();
  const ids = missing.map((m) => m.folderId);
  if (missing.length === 0 || coveredBy(dismissed, ids)) return null;
  const first = missing[0]!;
  return (
    <div className="update-toast whole-hover" role="status">
      <button type="button" className="update-restart" title="Moved or deleted. Open the project's folders to change where Kestrel looks." {...opener((newTab) => openProjectFolders(first.projectId, newTab))}>
        <FolderX aria-hidden />
        <span className="update-lines">
          <span className="update-action">Folders not found</span>
          <span className="update-detail">{missingText(missing)}</span>
        </span>
      </button>
      <button type="button" className="update-dismiss" aria-label="Dismiss" title="Hide until Kestrel is next opened" onClick={() => dismiss(ids.join('\n'))}>
        <X aria-hidden />
      </button>
    </div>
  );
}
