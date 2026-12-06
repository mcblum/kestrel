// Asked when a session started from a followup item is marked complete (Settings → Workflow → Completing a session):
// check the item off too? "Always mark as complete" stores the answer, so it is not asked again. Drawn by DialogShell,
// like Kestrel's other decisions.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ListChecks } from 'lucide-react';
import { DialogShell } from '../components/DialogShell.tsx';

export interface ItemToCheck {
  followup: string;
  text: string;
}

export interface ItemAnswer {
  check: boolean;
  always: boolean;
}

function CompleteItemDialog({ items, onAnswer }: { items: readonly ItemToCheck[]; onAnswer: (answer: ItemAnswer) => void }) {
  const [always, setAlways] = useState(false);
  const one = items.length === 1;
  const followups = [...new Set(items.map((item) => item.followup))];
  return (
    <DialogShell className="fu-complete-dialog" icon={<ListChecks size={20} aria-hidden />} busy={false}
      eyebrow={followups.length === 1 ? followups[0]! : 'Followups'}
      title={one ? 'Mark its followup item complete too?' : `Mark its ${items.length} followup items complete too?`}
      closeLabel="Not now" onClose={() => onAnswer({ check: false, always: false })}
      actions={<button type="button" className="pr-merge-confirm" data-autofocus onClick={() => onAnswer({ check: true, always })}>{one ? 'Mark item complete' : 'Mark items complete'}</button>}>
      <p>{one ? 'This session was started from a followup item:' : 'These sessions were started from followup items:'}</p>
      <ul className="fu-complete-items">
        {items.map((item, i) => <li key={i}><span>{item.text}</span>{followups.length > 1 && <small>{item.followup}</small>}</li>)}
      </ul>
      <label className="fu-complete-always">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
        Always mark as complete
      </label>
      <p className="fu-complete-note">You can change this in Settings → Workflow → Completing a session.</p>
    </DialogShell>
  );
}

/** Ask, and answer what the user chose; closing the dialog is Not now. */
export function askToCheckItems(items: readonly ItemToCheck[]): Promise<ItemAnswer> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  return new Promise((resolve) => {
    root.render(<CompleteItemDialog items={items} onAnswer={(answer) => {
      root.unmount();
      host.remove();
      resolve(answer);
    }} />);
  });
}
