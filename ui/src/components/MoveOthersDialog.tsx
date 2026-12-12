// After one folder's location was changed: the other folders the same move would fix, in Kestrel's
// confirmation dialog (DialogShell), each with its project and where it is now (GitHub issue 1). Move
// them asks the server, which finds them again itself (server/src/project-relocate.ts); Not now closes.
import { FolderSync } from 'lucide-react';
import { offerText, type FolderMove, type FolderMoveOffer } from '@kestrel/server/folder-moves';
import { DialogShell } from './DialogShell.tsx';
import { PathDetail } from './PathDetail.tsx';

interface MoveOthersDialogProps {
  move: FolderMove;
  offers: readonly FolderMoveOffer[];
  busy: boolean;
  onMove: () => void;
  onClose: () => void;
}

export function MoveOthersDialog({ move, offers, busy, onMove, onClose }: MoveOthersDialogProps) {
  const many = offers.length > 1;
  return (
    <DialogShell
      icon={<FolderSync size={20} />}
      eyebrow="Folders"
      title={many ? `Move ${offers.length} other folders too?` : 'Move another folder too?'}
      busy={busy}
      closeLabel="Not now"
      onClose={onClose}
      actions={<button type="button" className="pr-merge-confirm" data-autofocus disabled={busy} onClick={onMove}>{busy ? 'Moving…' : many ? 'Move them' : 'Move it'}</button>}
    >
      <p className="relocate-lead">{offerText(offers.length, move)}</p>
      <ul className="relocate-list">
        {offers.map((offer) => (
          <li key={offer.folderId}>
            <span className="relocate-project">{offer.projectName}</span>
            <PathDetail path={offer.to} />
          </li>
        ))}
      </ul>
    </DialogShell>
  );
}
