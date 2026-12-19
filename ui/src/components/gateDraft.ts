// A workflow card's draft (WorkflowAskCard.tsx): what its form holds while it is filled in, and the answers it sends.
// Kept through the app's own drafts (the store's `drafts`, per account on this machine), under one id per run and the
// stage it asks at (`workflow-ask:<run>:<stage>`, `options` for a start's), so the same card on the run's page and in
// the conversation shares it. It is removed when the card is answered, and swept (`staleAskDrafts`) once the run no
// longer waits on that card: answered elsewhere, withdrawn, or the run ended. The plain card before it kept its drafts
// in the factories' remembered choices (`kestrel.factories.gate.*`); those are swept once too.
import type { Field } from '@kestrel/agent-contract/shared/workflow-fields';
import { waitingForm } from '@kestrel/server/workflow-gates';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';

/** A field's value as the form holds it while it is filled in: a number is typed as text and read on sending. */
export type Draft = Record<string, string | string[] | boolean>;

export const readDraft = (raw: string): Draft => {
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Draft) : {};
  } catch {
    return {};
  }
};

/** The answers to send: empty text and empty picks are left out (unanswered), a number is read from its text. */
export function answersOf(form: readonly Field[], draft: Draft): Record<string, unknown> {
  const answers: Record<string, unknown> = {};
  for (const field of form) {
    const value = draft[field.id];
    if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) continue;
    answers[field.id] = field.kind === 'number' && typeof value === 'string' ? Number(value) : value;
  }
  return answers;
}

/** The draft a card opens with: what was answered already, then each field's default. */
export function firstDraft(form: readonly Field[], given: Record<string, unknown> | undefined): Draft {
  const draft: Draft = {};
  for (const field of form) {
    const value = given?.[field.id] ?? field.default;
    if (value === undefined) continue;
    draft[field.id] = typeof value === 'number' ? String(value) : (value as string | string[] | boolean);
  }
  return draft;
}

// ---- kept per card -----------------------------------------------------------------------------------------------------

export const ASK_DRAFT_PREFIX = 'workflow-ask:';
/** A draft of a run this computer no longer holds is kept this long, then swept. */
export const ASK_DRAFT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** The draft's id: the run, and the gate's stage or `options`. */
export const askDraftId = (runId: string, stage: string): string => `${ASK_DRAFT_PREFIX}${runId}:${stage || 'options'}`;

/** What is stored: the draft, and when it was last changed (to sweep one whose run is gone). */
export interface StoredAskDraft {
  at: number;
  values: Draft;
}

export function readStoredAskDraft(text: string): StoredAskDraft | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<StoredAskDraft>;
    return typeof value.at === 'number' && value.values && typeof value.values === 'object' ? { at: value.at, values: readDraft(JSON.stringify(value.values)) } : null;
  } catch {
    return null;
  }
}

export const storedAskDraft = (values: Draft, at: number): string => JSON.stringify({ at, values } satisfies StoredAskDraft);

/** Whether a run still waits on the card a draft id names. */
function stillAsked(run: Run, stage: string): boolean {
  const waiting = waitingForm(run);
  if (!waiting) return false;
  return stage === 'options' ? waiting.kind === 'options' : waiting.kind === 'gate' && waiting.stage === stage;
}

/**
 * The draft ids to remove: a run held here that no longer waits on that card (answered, withdrawn, ended), or a run not
 * held here whose draft was last changed longer ago than `ASK_DRAFT_KEEP_MS`. Pure.
 */
export function staleAskDrafts(ids: readonly string[], runs: readonly Run[], read: (id: string) => StoredAskDraft | null, now: number): string[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  return ids.filter((id) => {
    const rest = id.slice(ASK_DRAFT_PREFIX.length);
    const split = rest.lastIndexOf(':');
    if (split < 0) return true;
    const run = byId.get(rest.slice(0, split));
    if (run) return !stillAsked(run, rest.slice(split + 1));
    const stored = read(id);
    return !stored || now - stored.at > ASK_DRAFT_KEEP_MS;
  });
}

/** The keys the plain card before this one left in the factories' remembered choices. */
export const LEGACY_GATE_PREFIX = 'kestrel.factories.gate.';
