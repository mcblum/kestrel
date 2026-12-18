// A Scope of Work card in the conversation (design/scope-of-work/updates.md; specimen
// design/card-style-guide/ScopeUpdate.tsx): one change of the orchestrator's plan, its rows from the one rule
// (`scopeChanges`), its count, and one Show that opens the column on the scope as it is now (Hide while open).
import { memo } from 'react';
import { CircleMinus, CirclePlus, ClipboardList, Clock3, ArrowDown, ArrowUp, RotateCcw, Trash2, Undo2, type LucideIcon } from 'lucide-react';
import { SCOPE_CHANGE_WORDS, scopeChangeCount, type ScopeChangeAction, type ScopeReceipt } from '@kestrel/server/scope-of-work';
import { CardCaption, ResultRow } from '../components/InlineCard.tsx';
import { toggleScopeColumn, useScopeColumnShown } from './ScopeColumn.tsx';
import './scope-receipt.css';

const ICONS: Record<ScopeChangeAction, LucideIcon> = {
  added: CirclePlus, queued: Clock3, restored: RotateCcw, removed: Trash2, 'moved-earlier': ArrowUp, 'moved-later': ArrowDown, 'out-of-scope': CircleMinus, 'back-in-scope': Undo2,
};

/** The card's body, drawn the same by the conversation and the gallery's specimen. */
export function ScopeReceiptView({ receipt, shown, toggle }: { receipt: Pick<ScopeReceipt, 'changes'>; shown: boolean; toggle: (from: HTMLElement) => void }) {
  return <ResultRow className="scope-receipt">
    <CardCaption type={<><ClipboardList aria-hidden />Scope of Work</>}
      status={{ text: scopeChangeCount(receipt.changes.length) }}
      action={<button type="button" className="secondary-button" onClick={(e) => toggle(e.currentTarget)} aria-expanded={shown}
        aria-label={shown ? 'Hide Scope of Work' : 'Show Scope of Work'}>{shown ? 'Hide' : 'Show'}</button>} />
    <ul className="scope-changes">
      {receipt.changes.map(({ action, subject }, i) => {
        const Icon = ICONS[action];
        return <li key={`${action}:${subject}:${i}`}>
          <span><Icon size={14} aria-hidden />{SCOPE_CHANGE_WORDS[action]}</span>
          <span>{subject}</span>
        </li>;
      })}
    </ul>
  </ResultRow>;
}

export const ScopeReceiptCard = memo(function ScopeReceiptCard({ receipt }: { receipt: ScopeReceipt }) {
  const shown = useScopeColumnShown(receipt.sessionId);
  return <ScopeReceiptView receipt={receipt} shown={shown} toggle={(from) => toggleScopeColumn(receipt.sessionId, !shown, from)} />;
});
