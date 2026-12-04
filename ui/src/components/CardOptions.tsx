import { ReviewPermissionChoice, useReviewPermissionChoice } from './ReviewPermissionChoice.tsx';
import { askDialog } from './askDialog.ts';
// A card's own buttons, from its own option list: in the conversation (Decisions.tsx) and on a
// Needs you row (AttentionRow.tsx), so both offer exactly what the agent offered.
import type { InputCard } from '@kestrel/server/model';
import { ALWAYS_CHILDREN, INHERIT_CONFIRM } from '@kestrel/server/sandbox-inherit';

/**
 * A choice that changes a setting for every session asks first: "Always allow for sessions started by another session"
 * (issue 74). The answer then says it was confirmed, which the server requires (sandbox-allow/store.ts): null when the
 * person said no.
 */
async function confirmation(optionId: string): Promise<CardConfirm | null> {
  if (optionId !== ALWAYS_CHILDREN) return {};
  return (await askDialog(INHERIT_CONFIRM, 'Always allow')) ? { confirmed: true } : null;
}

/** What goes with a pick: `confirmed` when the person confirmed a choice that asks first. */
export type CardConfirm = { confirmed?: true };

interface Props {
  card: InputCard;
  onPick: (optionId: string, confirm: CardConfirm) => void;
  /**
   * `explicit`: the first `allow` option is the main button (plans, approvals on a row).
   * `plain`: the card's first option leads, as approval and question boxes always have.
   */
  variant?: 'explicit' | 'plain';
  /** The option being sent: its button says so and every button waits. */
  pendingId?: string | null;
  disabled?: boolean;
}

export function CardOptions({ card, onPick, variant = 'explicit', pendingId = null, disabled = false }: Props) {
  const review = card.tool === 'start_review' && card.options.some(o => o.id === 'auto');
  const choice = useReviewPermissionChoice(review ? card.id : undefined);
  const primary = variant === 'explicit' ? card.options.find((o) => o.role === 'allow')?.id : undefined;
  const waiting = disabled || pendingId !== null;
  return (
    <div className={`decision-options${variant === 'explicit' ? ' explicit' : ''}`}>
      {review && <ReviewPermissionChoice choice={choice} disabled={waiting} />}
      {card.options.filter(o => !review || (o.id !== 'manual' && o.id !== 'auto')).map((o) => (
        <button
          key={o.id}
          type="button"
          className={o.id === primary ? 'primary' : o.role === 'deny' ? 'deny' : ''}
          disabled={waiting}
          aria-busy={o.id === pendingId || undefined}
          onClick={async () => {
            const confirm = await confirmation(o.id);
            if (confirm) onPick(review && o.id === 'allow' && choice.override !== undefined ? (choice.override ? 'auto' : 'manual') : o.id, confirm);
          }}
        >
          {o.id === pendingId ? `${o.label}…` : o.label}
        </button>
      ))}
    </div>
  );
}
