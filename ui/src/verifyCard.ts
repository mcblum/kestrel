// What a verify card (Factories, design section 5; server: shared/verify-report.ts, suggestions/verify-kind.ts) draws,
// read from the suggestion alone: the rounds, each round's claims with their screenshots (and the same claim's shot of
// the round before, drawn as a second picture), the counts, the meta line and the buttons the server offers. Pure, so
// the window's wiring and look (VerifyReport.tsx) stay apart from it.
import { countsText, failedBefore, sanitizeVerifyReport, verifyCounts, verifyTitle, VERIFY_ANSWER, type VerifyCounts, type VerifyResult } from '@kestrel/agent-contract/shared/verify-report';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import type { PictureRef } from './components/useBlobUrl.ts';

export interface VerifyRowView {
  claim: string;
  result: VerifyResult;
  note: string;
  /** Drawn "Failed in round N" under a claim that failed in the round before. */
  failedBefore: number | null;
  /** Its screenshots, then the same claim's from the round before, by index in `pictures`. */
  shots: { picture: number; label: string }[];
  before: { picture: number; label: string } | null;
}

export interface VerifyRoundView {
  round: number;
  title: string;
  counts: VerifyCounts;
  countsText: string;
  meta: string;
  summary: string;
  rows: VerifyRowView[];
  /** Whether any claim has a screenshot: without one there is nothing to accept. */
  shows: boolean;
}

export interface VerifyCardView {
  verifierId: string;
  rounds: VerifyRoundView[];
  pictures: PictureRef[];
  canAccept: boolean;
  acceptLabel: string;
  acceptPrimary: boolean;
  canSend: boolean;
  sendLabel: string;
  openLabel: string;
  openPrimary: boolean;
}

/** The round's name in the selector, as drawn. */
export const roundName = (round: number): string => (round === 1 ? 'Round 1 · Initial check' : `Round ${round} · After fix`);

/** The card as drawn, or null when it is a quiet line instead (answered, put away or renewed). */
export function verifyCardView(s: Suggestion): VerifyCardView | null {
  const report = sanitizeVerifyReport(s.payload);
  if (!report || s.state !== 'open') return null;
  const pictures: PictureRef[] = [];
  const picture = (shot: { sessionId: string; kind: 'raw' | 'attachment'; ref: string; caption?: string; name: string }): number => pictures.push({ sessionId: shot.sessionId, kind: shot.kind, name: shot.ref, alt: shot.caption ?? shot.name }) - 1;
  const rounds = report.rounds.map((r, i): VerifyRoundView => {
    const prior = report.rounds[i - 1];
    const failed = failedBefore(report, r.round);
    const counts = verifyCounts(r.claims);
    return {
      round: r.round,
      title: verifyTitle(r),
      counts,
      countsText: countsText(counts),
      meta: [report.verifier || 'The verifier', report.machine, r.tokens ? `${r.tokens.toLocaleString('en-US')} tokens` : ''].filter(Boolean).join(' · '),
      summary: r.summary,
      shows: r.claims.some((c) => c.shots.length > 0),
      rows: r.claims.map((c) => {
        const earlier = prior?.claims.find((p) => p.claim === c.claim)?.shots[0];
        return {
          claim: c.claim,
          result: c.result,
          note: c.note,
          failedBefore: failed.has(c.claim) ? r.round - 1 : null,
          shots: c.shots.map((shot) => ({ picture: picture(shot), label: shot.caption ?? shot.name })),
          before: earlier && c.shots.length ? { picture: picture(earlier), label: earlier.caption ?? `Round ${r.round - 1}` } : null,
        };
      }),
    };
  });
  const button = (id: string) => s.buttons.find((b) => b.id === id);
  const accept = button(VERIFY_ANSWER.accept);
  const send = button(VERIFY_ANSWER.send);
  const open = button(VERIFY_ANSWER.open);
  return {
    verifierId: report.verifierId,
    rounds,
    pictures,
    canAccept: !!accept,
    acceptLabel: accept?.label ?? '',
    acceptPrimary: !!accept?.primary,
    canSend: !!send,
    sendLabel: send?.label ?? '',
    openLabel: open?.label ?? 'Open QA session',
    openPrimary: !!open?.primary,
  };
}
