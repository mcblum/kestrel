// A verify card in the conversation it was raised in (Factories, design section 5), as Design drew it
// (design/factory-cards/): the round's heading and meta, a filter by result, one row per claim with its screenshots
// (enlarged in a dialog, with the same claim's shot of the round before), the round selector once there was a second,
// and the footer Open QA session, Accept, Send failure to builder. Red declines (the suggestion's dismiss), yellow
// minimizes, green docks it small. What it draws is read from the suggestion alone (verifyCard.ts); docked and minimized
// are remembered per card.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, CircleMinus, CircleX, ExternalLink, GalleryHorizontalEnd, ZoomIn, type LucideIcon } from 'lucide-react';
import { suggestionMark, type Suggestion } from '@kestrel/agent-contract/core';
import { VERIFY_ANSWER, VERIFY_RESULTS, VERIFY_RESULT_LABEL, type VerifyResult } from '@kestrel/agent-contract/reviews';
import { roundName, verifyCardView, type VerifyRowView } from '../verifyCard.ts';
import { saveCardSetting, useCardMinimized, useCardSetting } from '../cardMinimized.ts';
import { openSession } from '../route.ts';
import { useApp, useCardSubmission } from '../store.ts';
import { suggestionActions } from '../suggestionsApi.ts';
import { InteractionCard } from './InteractionCard.tsx';
import { SuggestionLine } from './SuggestionCard.tsx';
import { useBlobUrls, type PictureRef } from './useBlobUrl.ts';
import '../styles/verify-card.css';

const NO_PICTURES: PictureRef[] = [];
const SYMBOL: Record<VerifyResult, LucideIcon> = { works: CircleCheck, fails: CircleX, 'could not try': CircleMinus };
const COUNT_WORD: Record<VerifyResult, string> = { works: 'work', fails: 'fail', 'could not try': 'could not try' };
const tone = (r: VerifyResult): string => `verify-r-${VERIFY_RESULTS.indexOf(r)}`;

function Status({ result }: { result: VerifyResult }) {
  const Icon = SYMBOL[result];
  return <span className={`verify-status ${tone(result)}`}><Icon aria-hidden />{VERIFY_RESULT_LABEL[result]}</span>;
}

export const VerifyReport = memo(function VerifyReport({ sessionId, suggestion }: { sessionId: string; suggestion: Suggestion }) {
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const view = useMemo(() => verifyCardView(suggestion), [suggestion]);
  const urls = useBlobUrls(view?.pictures ?? NO_PICTURES, suggestion.id);
  const closed = useApp((s) => s.putAway.has(suggestionMark(suggestion)));
  const [minimized, minimize] = useCardMinimized(`verify.${suggestion.id}.min`);
  const docked = useCardSetting(`verify.${suggestion.id}.dock`, '0') === '1';
  const [chosenRound, chooseRound] = useState<number | null>(null);
  const [filter, setFilter] = useState<VerifyResult | null>(null);
  const [viewer, setViewer] = useState<{ row: VerifyRowView; before: boolean } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (viewer) dialog.current?.showModal();
  }, [viewer]);
  if (!view || (closed && suggestion.state === 'open')) return <SuggestionLine sessionId={sessionId} suggestion={suggestion} />;
  const latest = view.rounds.at(-1)!;
  const shown = view.rounds.find((r) => r.round === chosenRound) ?? latest;
  const onLatest = shown === latest;
  const rows = shown.rows.filter((r) => filter === null || r.result === filter);
  const answer = (button: string) => void suggestionActions.answer(sessionId, suggestion.id, button);
  const busy = !!submission && !submission.sent;
  const picked = viewer ? (viewer.before ? viewer.row.before : viewer.row.shots[0]) : null;
  return (
    <div className={`verify-card${docked ? ' docked' : ''}`}>
      <InteractionCard
        title={shown.title}
        label={`Verification · Round ${shown.round}`}
        minimized={minimized}
        onMinimize={minimize}
        compact={docked}
        expanded={!docked}
        resize={{ label: docked ? 'Expand report' : 'Dock report', onClick: () => saveCardSetting(`verify.${suggestion.id}.dock`, docked ? '0' : '1') }}
        minimizedStatus={{ title: 'Verification', preview: latest.countsText }}
        cancel={{ label: 'Cancel verification', effect: 'Declines the report and stops its rounds. A run waiting on it pauses at this stage.' }}
        onExit={() => void suggestionActions.dismiss(sessionId, suggestion.id)}
        busy={busy}
        footer={
          <div className="interaction-card-actions">
            <button type="button" className={view.openPrimary ? 'primary-button' : 'secondary-button'} onClick={() => openSession(view.verifierId)}>
              {view.openLabel} <ExternalLink aria-hidden />
            </button>
            {view.canAccept && onLatest && <button type="button" className={view.acceptPrimary ? 'primary-button' : 'secondary-button'} disabled={busy} onClick={() => answer(VERIFY_ANSWER.accept)}>{view.acceptLabel}</button>}
            {view.canSend && onLatest && <button type="button" className="primary-button" disabled={busy} onClick={() => answer(VERIFY_ANSWER.send)}>{view.sendLabel}</button>}
          </div>
        }
      >
        <div className="verify-meta">{shown.meta}</div>
        {view.rounds.length > 1 && (
          <label className="verify-round">
            Report{' '}
            <select value={shown.round} onChange={(e) => { chooseRound(Number(e.target.value)); setFilter(null); }}>
              {view.rounds.map((r) => <option key={r.round} value={r.round}>{roundName(r.round)}</option>)}
            </select>
          </label>
        )}
        <div className="verify-counts">
          {VERIFY_RESULTS.map((result) => {
            const Icon = SYMBOL[result];
            const n = result === 'works' ? shown.counts.works : result === 'fails' ? shown.counts.fails : shown.counts.untried;
            return (
              <button type="button" key={result} className={filter === result ? 'chosen' : ''} aria-pressed={filter === result} aria-label={`Filter ${VERIFY_RESULT_LABEL[result]}`} onClick={() => setFilter(filter === result ? null : result)}>
                <Icon className={tone(result)} aria-hidden /><b>{n}</b>{COUNT_WORD[result]}
              </button>
            );
          })}
        </div>
        <div className="verify-rows" tabIndex={0} aria-label="Claim results">
          {rows.map((r) => (
            <div className="verify-row" key={r.claim}>
              <Status result={r.result} />
              <div>
                <strong>{r.claim}</strong>
                {r.note && <p>{r.note}</p>}
                {r.failedBefore !== null && <small>Failed in round {r.failedBefore}</small>}
              </div>
              {r.shots[0] && (
                <button type="button" className="verify-thumb" aria-label={`Enlarge ${r.shots[0].label}`} onClick={() => setViewer({ row: r, before: false })}>
                  <img src={urls[r.shots[0].picture] || undefined} alt="" />
                  <span>{r.before ? '2' : ''}<ZoomIn aria-hidden /></span>
                </button>
              )}
            </div>
          ))}
          {filter !== null && rows.length === 0 && <p className="verify-meta">No claims with this result.</p>}
        </div>
        {!shown.shows && <p className="verify-meta">No screenshots were available to sign off.</p>}
      </InteractionCard>
      <dialog ref={dialog} onClose={() => setViewer(null)} className="verify-modal">
        {viewer && picked && (
          <>
            <div className="verify-meta"><GalleryHorizontalEnd aria-hidden /> Round {viewer.before ? shown.round - 1 : shown.round} · Screenshot</div>
            <h2>{picked.label}</h2>
            <img src={urls[picked.picture] || undefined} alt={picked.label} />
            {viewer.row.before && (
              <div className="verify-shot-tabs">
                {[false, true].map((before) => (
                  <button type="button" className="secondary-button" aria-pressed={viewer.before === before} key={String(before)} onClick={() => setViewer({ row: viewer.row, before })}>
                    Round {before ? shown.round - 1 : shown.round}
                  </button>
                ))}
              </div>
            )}
            <p>{viewer.row.note}</p>
          </>
        )}
        <button type="button" className="secondary-button" onClick={() => dialog.current?.close()}>Close</button>
      </dialog>
    </div>
  );
});
