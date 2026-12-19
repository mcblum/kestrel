// What a run waiting on the person shows them (Factories design, section 15, "Options at start, conditions and gates
// that ask"): the gate card's payload (its question, its open ways, its form) and the options card's, made once here for
// the card, the pages and a phone alike. A phone draws no field yet (`PHONE_FIELD_KINDS`): a card with a field it cannot
// draw says the run waits at the desk (`atDeskOf`), and a phone's answer with no form fills the defaults or is refused
// naming the required field. Pure and browser-safe.
import { END, gateChoices, picksOwnWay } from '@kestrel/agent-contract/shared/workflow';
import { flatAnswers, openWays, type Run } from '@kestrel/agent-contract/shared/workflow-run';
import { isAnswered, parseForm, type Answers, type AnswerValue, type Field, type FieldKind } from '@kestrel/agent-contract/shared/workflow-fields';
import { holds, passThrough } from '@kestrel/agent-contract/shared/workflow-conditions';
import type { SuggestionButton } from '@kestrel/agent-contract/shared/suggestions';

// The gate card itself (server workflows/gate-kind.ts): its kind, its buttons and its payload, read by the window too.
export const GATE_KIND = 'factory-gate';
/** The one button of a card whose way is picked from its answers, or that has one way, or asks for options. */
export const CONTINUE = 'continue';
export const choiceId = (stage: string): string => `to:${stage}`;

export interface GatePayload {
  runId: string;
  workflow: string;
  /** The gate's stage id; '' on a card asking for a run's options. */
  stage: string;
  stageName: string;
  question: string;
  choices: { stage: string; when: string }[];
  /** The fields to fill in: the gate's form, or the workflow's options. */
  form?: Field[];
  /** What was answered already (a start's own answers, shown filled in). */
  given?: Record<string, unknown>;
  /** The card picks its way from the answers (or has one way): one Continue. */
  auto?: true;
  /** The card asks for a run's options before its first stage. */
  options?: true;
  /** Which visit of the run the gate's card was raised at (`Run.visits`); absent on a card from before it was kept. */
  visit?: number;
  /** Why a phone, which draws no fields yet, is not the place to answer (`PHONE_FIELD_KINDS`). */
  atDesk?: string;
}

const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function asGatePayload(raw: Record<string, unknown>): GatePayload | null {
  const choices = Array.isArray(raw.choices) ? raw.choices.flatMap((c) => (c && typeof c === 'object' && typeof (c as { stage?: unknown }).stage === 'string' ? [{ stage: (c as { stage: string }).stage, when: String((c as { when?: unknown }).when ?? '') }] : [])) : [];
  const text = (v: unknown) => (typeof v === 'string' ? v : null);
  const [runId, workflow, stage, stageName, question] = [text(raw.runId), text(raw.workflow), text(raw.stage), text(raw.stageName), text(raw.question)];
  const options = raw.options === true;
  if (!runId || !workflow || stage === null || (!stage && !options) || !stageName || question === null || (choices.length === 0 && !options)) return null;
  const form = raw.form === undefined ? null : parseForm(raw.form, 'form');
  if (form && !form.ok) return null;
  return {
    runId, workflow, stage, stageName, question, choices,
    ...(form?.ok ? { form: form.fields } : {}),
    ...(obj(raw.given) ? { given: raw.given } : {}),
    ...(raw.auto === true ? { auto: true as const } : {}),
    ...(options ? { options: true as const } : {}),
    ...(typeof raw.visit === 'number' && Number.isInteger(raw.visit) && raw.visit >= 0 ? { visit: raw.visit } : {}),
    ...(typeof raw.atDesk === 'string' ? { atDesk: raw.atDesk } : {}),
  };
}

/** The answers a press carries (JSON in its text), or {}; refused in words when they cannot be read. */
export function answersOfText(text: string | undefined): Record<string, unknown> {
  if (!text?.trim()) return {};
  try {
    const value = JSON.parse(text) as unknown;
    if (obj(value)) return value;
  } catch {
    // Said below.
  }
  throw new Error('The answers did not arrive in a form Kestrel can read. Answer again.');
}

/** The field kinds a phone draws on a card. None yet: they are drawn at the desk. */
export const PHONE_FIELD_KINDS: readonly FieldKind[] = [];

/** Why a phone is not the place to answer a form, or null when it can draw every field of it. */
export function atDeskOf(form: readonly Field[] | undefined): string | null {
  if (!form || form.every((f) => PHONE_FIELD_KINDS.includes(f.kind))) return null;
  return 'Waits at the desk: it asks you to fill in a form a phone cannot show yet.';
}

/** A gate's card as it is raised: its question, its open ways (all of them when it picks its own), its form. */
export function gatePayloadOf(run: Run, stageId: string): Record<string, unknown> {
  const stage = run.def.stages[stageId]!;
  const ways = picksOwnWay(stage) ? stage.to : openWays(run, stageId);
  const atDesk = atDeskOf(stage.form);
  return {
    runId: run.id,
    workflow: run.def.name,
    stage: stageId,
    stageName: stage.name,
    question: stage.prompt,
    choices: ways.map((t) => ({ stage: t.stage, when: t.when })),
    ...(stage.form ? { form: stage.form } : {}),
    ...(picksOwnWay(stage) || (stage.form && ways.length === 1) ? { auto: true } : {}),
    visit: run.visits,
    ...(atDesk ? { atDesk } : {}),
  };
}

/** What the options card's stage is called on the card and the run's page (design/workflow-inputs). */
export const START_OPTIONS = 'Start options';

/** The card asking for a run's options before its first stage, with what was answered already filled in. */
export function optionsPayloadOf(run: Run): Record<string, unknown> {
  const fields = run.def.options ?? [];
  const atDesk = atDeskOf(fields);
  return {
    runId: run.id,
    workflow: run.def.name,
    stage: '',
    stageName: START_OPTIONS,
    question: 'Choose how this run starts',
    choices: [],
    form: fields,
    given: run.startWait?.given ?? {},
    options: true,
    ...(atDesk ? { atDesk } : {}),
  };
}

/**
 * Whether a card asks what the run waits on now: its options card while it waits for its options, else the card of the
 * gate it is at, raised at this visit. A card of the same run for an earlier step (its options once it is at a gate, the
 * gate before this one, or this gate on an earlier way round, whose choices may differ now) does not. A gate's card from
 * before visits were kept counts only when it offers what the gate offers now: the same ways, picked the same way.
 */
export function cardAsksNow(payload: GatePayload | null, run: Run): boolean {
  if (!payload || payload.runId !== run.id) return false;
  if (run.startWait) return payload.options === true;
  if (payload.options === true || !run.at || payload.stage !== run.at || !run.def.stages[run.at]) return false;
  if (payload.visit !== undefined) return payload.visit === run.visits;
  const now = asGatePayload(gatePayloadOf(run, run.at));
  return now !== null && (now.auto === true) === (payload.auto === true) && JSON.stringify(now.choices) === JSON.stringify(payload.choices);
}

/** What a run waits on the person to fill in now, for a page: the options, a gate's form, or nothing. */
export function waitingForm(run: Pick<Run, 'state' | 'at' | 'def' | 'startWait' | 'ask' | 'wait'>): { kind: 'options' | 'gate'; fields: Field[]; stage: string | null } | null {
  if (run.state !== 'waiting' || run.ask || run.wait) return null;
  if (run.startWait) return { kind: 'options', fields: run.def.options ?? [], stage: null };
  const stage = run.at ? run.def.stages[run.at] : undefined;
  return stage?.form ? { kind: 'gate', fields: stage.form, stage: run.at } : null;
}

// ---- what the card shows beside its answers (design/workflow-inputs) ------------------------------------------------

/** The card's buttons: one Continue (Start run on an options card) when it picks its way or has one, else a way each. */
export function gateButtons(gate: Pick<GatePayload, 'options' | 'auto' | 'choices'>): SuggestionButton[] {
  if (gate.options || gate.auto) return [{ id: CONTINUE, label: gate.options ? 'Start run' : 'Continue', primary: true }];
  return gateChoices(gate.choices).map((c) => ({ id: choiceId(c.stage), label: c.label, ...(c.primary ? { primary: true } : {}) }));
}

/** A stage's name as a card says where a run goes next: its name, or Finish. */
export const stageNameOf = (def: Run['def'], id: string): string => (id === END ? 'Finish' : (def.stages[id]?.name ?? id));

/**
 * Where the run goes once the card is answered with `answers`, for its "Next" line: the first stage a start enters (its
 * stages left out by those answers passed through), or the way a gate's answers pick, or its one way; null when the
 * person picks it with a button.
 */
export function nextStageOf(run: Pick<Run, 'def' | 'options' | 'answers' | 'route' | 'startWait'>, gate: Pick<GatePayload, 'options' | 'auto' | 'stage'>, answers: Readonly<Record<string, AnswerValue>>): string | null {
  if (gate.options) {
    const flat = flatAnswers({ options: answers as Answers, answers: run.answers });
    let id: string | undefined = run.route ? run.route[run.startWait?.at ?? 0] : run.def.start;
    for (let n = 0; id && id !== END && n <= Object.keys(run.def.stages).length; n++) {
      const stage: Run['def']['stages'][string] | undefined = run.def.stages[id];
      if (!stage?.only || holds(stage.only, flat)) return id;
      const at: number = run.route?.indexOf(id) ?? -1;
      id = at >= 0 ? (run.route![at + 1] ?? END) : passThrough(stage.to.filter((t) => !t.if || holds(t.if, flat)))?.stage;
    }
    return id ?? null;
  }
  if (!gate.auto) return null;
  return openWays(run, gate.stage, answers as Answers)[0]?.stage ?? null;
}

/** The first required field left unanswered, which the card's "Next" line asks for ("Choose an order to continue"). */
export function firstMissing(form: readonly Field[], answers: Readonly<Record<string, unknown>>): Field | null {
  return form.find((f) => f.required && !isAnswered((answers[f.id] ?? null) as AnswerValue | null)) ?? null;
}

/** "Choose an order to continue", "Fill in review focus to continue". */
export function missingWords(field: Field): string {
  const label = field.label.toLowerCase();
  if (field.kind === 'choice' || field.kind === 'choices') return `Choose ${/^[aeiou]/.test(label) ? 'an' : 'a'} ${label} to continue`;
  return `Fill in ${label} to continue`;
}
