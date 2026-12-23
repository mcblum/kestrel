// Add file at the head of the Artifacts page and of a project's or factory's Artifacts tab, with New folder in the menu
// attached to it (docs/designs/kestrel-artifacts.md, section 21).
import { Plus } from 'lucide-react';
import type { ArtifactOwner } from '@kestrel/navigation';
import { SplitButton } from '../components/SplitButton.tsx';
import { opener, openView } from '../route.ts';
import { startNewFolder } from './artifactNames.ts';

/** Add file, opened from a library: the Artifacts page's, or an owner's tab, which it starts in and goes back to. */
const addFileOpener = (owner?: ArtifactOwner) => opener((newTab) => openView({ kind: 'artifacts', add: true, ...(owner ? { owner } : {}) }, newTab));

/** `removed`: over the removed files, where no folder can be made. */
export function AddFileButton({ owner, removed = false }: { owner?: ArtifactOwner; removed?: boolean }) {
  const label = <><Plus aria-hidden />Add file</>;
  if (removed) return <button type="button" className="primary-button small" {...addFileOpener(owner)}>{label}</button>;
  return (
    <SplitButton variant="primary" {...addFileOpener(owner)} menu={{ label: 'More ways to add', items: [{ id: 'folder', label: 'New folder' }], onPick: () => startNewFolder(owner) }}>
      {label}
    </SplitButton>
  );
}
