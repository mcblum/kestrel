// Asks before an item that has not started leaves a run, and once more before it leaves Followups too.
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { LaidItem } from '@kestrel/factories';
import { DialogShell } from '../../components/DialogShell.tsx';
import { SplitButton } from '../../components/SplitButton.tsx';

export function RemoveItem({ item, place, remove, close }: { item: LaidItem; /** Its track and step. */ place: string; remove: (deletes: boolean) => void; close: () => void }) {
  const [deleting, setDeleting] = useState(false);
  const done = (deletes: boolean) => { remove(deletes); close(); };
  if (deleting) return <DialogShell key="delete" danger focusClose icon={<Trash2 size={20} aria-hidden />} eyebrow={place} title={`Delete #${item.number} from Followups?`} busy={false} onClose={close}
    actions={<button type="button" className="pr-merge-confirm" onClick={() => done(true)}>Remove and delete item</button>}>
    <p><strong>{item.text}</strong></p>
    <p>It leaves this run and the list in Followups.</p>
  </DialogShell>;
  return <DialogShell key="remove" className="run-remove" icon={<Trash2 size={20} aria-hidden />} eyebrow={place} title={`Remove #${item.number} from this run?`} busy={false} onClose={close}
    actions={<SplitButton variant="primary" data-autofocus onClick={() => done(false)}
      menu={{ label: 'More ways to remove it', items: [{ id: 'delete', label: 'Remove from run and delete item…' }], onPick: () => setDeleting(true) }}>Remove from run</SplitButton>}>
    <p><strong>{item.text}</strong></p>
    <p>This queued item will stay in Followups for later.</p>
  </DialogShell>;
}
