// An approval answered from a Needs you row: exactly what would run, readable in full, and the
// card's own options. The answer goes to the same endpoint as the card in the conversation; while
// it is on its way the buttons wait, and a refusal shows here, on the row.
import { useEffect, useState } from 'react';
import type { InputCard } from '@kestrel/agent-contract/core';
import { ShieldCheck } from 'lucide-react';
import { PageCards } from '../components/InlineCard.tsx';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { CardOptions } from '../components/CardOptions.tsx';
import { DelegationRequest, isDelegationRequest } from '../components/DelegationRequest.tsx';
import { actions, useCardSubmission, type CardAnswer } from '../store.ts';

/** Longer than this (in lines or characters) folds, with a control to show all of it. */
const FOLD_LINES = 6;
const FOLD_CHARS = 480;

/** A command in full, or its first lines clearly faded with a control to show all of it. */
export function CommandDetail({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.split('\n').length > FOLD_LINES || text.length > FOLD_CHARS;
  if (!text.trim()) return null;
  return (
    <div className="qrow-command-wrap">
      <pre className={`qrow-command${long && !open ? ' folded' : ''}`}>{text}</pre>
      {long && (
        <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  );
}

/** How an answer given here goes: sent, then taken or refused. */
export type AnswerStep = 'sent' | 'taken' | 'refused';

export function ApprovalDecision({ sessionId, card, onStep }: { sessionId: string; card: InputCard; onStep?: (step: AnswerStep) => void }) {
  const submission = useCardSubmission(sessionId, 'input', card.id);
  const [error, setError] = useState<string | null>(null);
  // Another card (or the same one answered elsewhere): start clean.
  useEffect(() => {
    setError(null);
  }, [card.id]);

  const pick = async (answer: CardAnswer) => {
    setError(null);
    onStep?.('sent');
    const refused = await actions.answerHere(sessionId, card.id, answer);
    onStep?.(refused ? 'refused' : 'taken');
    // The row leaves the list when the session runs again; with another card still waiting it
    // stays, so fetch the conversation again to show that one.
    actions.loadDetail(sessionId, true);
    if (refused) setError(refused);
  };

  return (
    <div className="qrow-decide">
      <PageCards>{isDelegationRequest(card) ? (
        <DelegationRequest key={card.id} card={card} disabled={!!submission} onAnswer={(answer) => void pick(answer)} />
      ) : (
        <InteractionCard key={card.id} title={card.title} icon={<ShieldCheck />} cancel={{ label: 'Cancel approval', effect: 'Declines the approval; nothing is run.' }} acknowledge={card.options.length === 0} busy={!!submission} onExit={() => void pick({ cancelled: true })}
          footer={<CardOptions buttons card={card} onPick={(optionId, confirm) => void pick({ optionId, ...confirm })} pendingId={submission?.optionId ?? null} disabled={!!submission} />}>
          <CommandDetail text={card.detail} />
        </InteractionCard>
      )}</PageCards>
      {submission && <div role="status">{submission.sent ? 'Sent' : 'Sending…'}</div>}
      {error && (
        <p className="qrow-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
