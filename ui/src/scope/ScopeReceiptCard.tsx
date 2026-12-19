// A Scope of Work card in the conversation (design/scope-of-work/updates.md; design/card-style-guide/inline.md):
// one change of the orchestrator's plan, its rows from the one rule (`scopeChanges`), its count, and one Show that
// opens the column on the scope as it is now (Hide while open). A summary: one change is one quiet line ("Added ·
// <title>"), since the card it follows (Delegated to) already names the work; several are a change list.
import { memo } from 'react';
import { ClipboardList } from 'lucide-react';
import { SCOPE_CHANGE_WORDS, scopeChangeCount, type ScopeReceipt } from '@kestrel/agent-contract/shared/scope-of-work';
import { SummaryCard } from '../components/InlineCard.tsx';
import { toggleScopeColumn, useScopeColumnShown } from './ScopeColumn.tsx';

/** The card, drawn the same by the conversation and the gallery's specimen. */
export function ScopeReceiptView({ receipt, shown, toggle }: { receipt: Pick<ScopeReceipt, 'changes'>; shown: boolean; toggle: (from: HTMLElement) => void }) {
  const { changes } = receipt;
  const one = changes.length === 1 ? changes[0]! : null;
  return <SummaryCard className="scope-receipt" icon={<ClipboardList aria-hidden />} type="Scope of Work"
    status={{ text: one ? `${SCOPE_CHANGE_WORDS[one.action]} · ${one.subject}` : scopeChangeCount(changes.length) }}
    rows={one ? undefined : changes.map(({ action, subject }) => [SCOPE_CHANGE_WORDS[action], subject] as const)}
    action={<button type="button" className="secondary-button" onClick={(e) => toggle(e.currentTarget)} aria-expanded={shown}
      aria-label={shown ? 'Hide Scope of Work' : 'Show Scope of Work'}>{shown ? 'Hide' : 'Show'}</button>} />;
}

export const ScopeReceiptCard = memo(function ScopeReceiptCard({ receipt }: { receipt: ScopeReceipt }) {
  const shown = useScopeColumnShown(receipt.sessionId);
  return <ScopeReceiptView receipt={receipt} shown={shown} toggle={(from) => toggleScopeColumn(receipt.sessionId, !shown, from)} />;
});
