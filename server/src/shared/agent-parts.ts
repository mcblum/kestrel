// What an agent's parts came to (Factories, docs/designs/factories.md sections 4 and 15): one small record per part an
// agent of the book ran, keyed by the part's session, holding the agent and version that ran it (`Session.ranBy`) and
// counters written at the moment each thing happens (agent-book/parts.ts). The scorecard is worked out from these
// alone, by `scorecardOf`; nothing scans a conversation and nothing is counted per request.
//
// Across the account the records travel as one book per computer (`agent-parts|<machine id>` in the `agent-parts`
// list), each holding only the parts that computer ran, as fields `p|<session>` stamped when the part last changed.
// A part of a project kept off Kestrel Connect never leaves the computer it ran on. Pure and browser-safe.
import { keepFields, type FieldValue, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import type { RoleKind } from '@kestrel/agent-contract/shared/roles';
import { notesFieldsOf, travellingNotes } from '@kestrel/agent-contract/shared/agent-notes';

export const AGENT_PARTS_LIST = 'agent-parts';
export const agentPartsLabel = (machine: string): string => `agent-parts|${machine}`;

/** The parts kept of one agent (the newest), here and in a computer's record: what the scorecard is read from. */
export const PARTS_PER_AGENT = 200;
/** Versions drawn as bars, the newest. */
export const SCORE_BARS = 6;
/** Who ran a part before this computer had an account; read as this computer's own. */
export const LOCAL_PART_MACHINE = 'local';

/** One part an agent ran, as stored (one row per session, `agent_parts`). */
export interface AgentPart {
  session: string;
  /** The computer that ran it: the only one that writes it. */
  machine: string;
  agent: string;
  version: number;
  /** The project it ran in on that computer, by id; null for none. Read only there, to keep a part of a project kept off at home. */
  project: string | null;
  /** When it last changed: its stamp across the account. */
  at: number;
  /** A turn of it ended complete. */
  done: boolean;
  /** Times its design was sent back. */
  sentBack: number;
  /** Review findings handed to it. */
  findings: number;
  /** Review rounds used on its work. */
  rounds: number;
  /** Times it was passed on to a fallback because its runner could not run. */
  fallback: number;
  /** Tokens its turns used. */
  tokens: number;
  /** Verify claims tried on its work (or, for a verify part, that it tried): works and fails, never "could not try". */
  claimsTried: number;
  /** Of those, the claims that failed. */
  claimsFailed: number;
  /** When a turn of it first ended complete (from 2026-12-17; absent on a part done before): the period Results counts it in. */
  doneAt?: number;
}

/** A fact written the moment it happens: each one function in agent-book/parts.ts. */
export type PartFact =
  | { kind: 'done' }
  | { kind: 'sent-back' }
  | { kind: 'findings'; count: number }
  | { kind: 'rounds'; count: number }
  | { kind: 'fallback' }
  | { kind: 'tokens'; count: number }
  | { kind: 'claims'; tried: number; failed: number };

/** A new part, with nothing counted yet. */
export const newPart = (base: Pick<AgentPart, 'session' | 'machine' | 'agent' | 'version' | 'project'>, at: number): AgentPart => ({ ...base, at, done: false, sentBack: 0, findings: 0, rounds: 0, fallback: 0, tokens: 0, claimsTried: 0, claimsFailed: 0 });

const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** The part with a fact counted, stamped `at`; the same part when the fact adds nothing (a second "done", no tokens). */
export function withFact(part: AgentPart, fact: PartFact, at: number): AgentPart {
  switch (fact.kind) {
    case 'done': return part.done ? part : { ...part, done: true, doneAt: at, at };
    case 'sent-back': return { ...part, sentBack: part.sentBack + 1, at };
    case 'findings': return whole(fact.count) ? { ...part, findings: part.findings + whole(fact.count), at } : part;
    case 'rounds': return whole(fact.count) ? { ...part, rounds: part.rounds + whole(fact.count), at } : part;
    case 'fallback': return { ...part, fallback: part.fallback + 1, at };
    case 'tokens': return whole(fact.count) ? { ...part, tokens: part.tokens + whole(fact.count), at } : part;
    case 'claims': return whole(fact.tried) ? { ...part, claimsTried: part.claimsTried + whole(fact.tried), claimsFailed: part.claimsFailed + Math.min(whole(fact.failed), whole(fact.tried)), at } : part;
  }
}

// ---- the parts as a book across the account --------------------------------------------------------------------------

const KEY = 'p|';
export const partKey = (session: string): string => `${KEY}${session}`;
const ID = /^[\w-]{1,80}$/;
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1e12 ? v : 0);

/** A part as a field's value: short names, since a computer's record holds up to PARTS_PER_AGENT of each agent. */
export const partValue = (p: AgentPart): FieldValue => ({ m: p.machine, a: p.agent, v: p.version, p: p.project, d: p.done, s: p.sentBack, f: p.findings, r: p.rounds, b: p.fallback, t: p.tokens, ...(p.claimsTried ? { q: p.claimsTried, x: p.claimsFailed } : {}), ...(p.doneAt !== undefined ? { e: p.doneAt } : {}) }) as unknown as FieldValue;

/** A field back as a part, or null when it cannot be read. */
export function partOfField(key: string, at: number, value: unknown): AgentPart | null {
  if (!key.startsWith(KEY)) return null;
  const session = key.slice(KEY.length);
  const v = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (!v || !ID.test(session) || typeof v.m !== 'string' || !v.m || v.m.length > 200 || typeof v.a !== 'string' || !ID.test(v.a)) return null;
  if (!Number.isInteger(v.v) || (v.v as number) < 1) return null;
  return { session, machine: v.m, agent: v.a, version: v.v as number, project: typeof v.p === 'string' ? v.p : null, at, done: v.d === true, sentBack: count(v.s), findings: count(v.f), rounds: count(v.r), fallback: count(v.b), tokens: count(v.t), claimsTried: count(v.q), claimsFailed: Math.min(count(v.x), count(v.q)), ...(typeof v.e === 'number' && Number.isFinite(v.e) && v.e > 0 ? { doneAt: v.e } : {}) };
}

/** The parts as fields. */
export const partsAsFields = (parts: readonly AgentPart[]): Fields => Object.fromEntries(parts.map((p) => [partKey(p.session), [p.at, partValue(p)] as const]));

/** The fields as parts; what cannot be read is left out. */
export const partsOfFields = (fields: Fields): AgentPart[] => Object.entries(fields).flatMap(([key, [at, value]]) => partOfField(key, at, value) ?? []);

/** Of each agent's parts, the newest PARTS_PER_AGENT. */
export function boundedParts(parts: readonly AgentPart[]): AgentPart[] {
  const byAgent = new Map<string, AgentPart[]>();
  for (const p of parts) byAgent.set(p.agent, [...(byAgent.get(p.agent) ?? []), p]);
  return [...byAgent.values()].flatMap((list) => [...list].sort((a, b) => b.at - a.at || a.session.localeCompare(b.session)).slice(0, PARTS_PER_AGENT));
}

/** Whose a part is here: this computer's id, or `local` for a part run before it had an account. */
export const partIsMine = (p: Pick<AgentPart, 'machine'>, me: string): boolean => p.machine === me || p.machine === LOCAL_PART_MACHINE;

export interface PartsPrivacy {
  me: string;
  /** Project ids kept off Kestrel Connect (`none` for sessions with no project). */
  keptOff: readonly string[];
  localAgents?: ReadonlySet<string>;
}

/**
 * What of the parts leaves this computer: only its own, named by its id, less those of a project kept off; bounded. With
 * them its answers to which projects have an agent's notes (shared/agent-notes.ts), less a kept-off project's.
 */
export function travellingParts(fields: Fields, privacy: PartsPrivacy): Fields {
  const mine = partsOfFields(fields).filter((p) => partIsMine(p, privacy.me) && !privacy.localAgents?.has(p.agent) && !privacy.keptOff.includes(p.project ?? 'none'));
  return { ...partsAsFields(boundedParts(mine.map((p) => ({ ...p, machine: privacy.me })))), ...travellingNotes(fields, privacy.me, LOCAL_PART_MACHINE, privacy.keptOff) };
}

/** What arrives: another computer's parts and notes answers as they are, and this computer's own only as it last sent them (after a reinstall). */
export const arrivingParts = (fields: Fields): Fields => ({ ...partsAsFields(partsOfFields(fields)), ...notesFieldsOf(fields) });

/** The parts as this computer keeps them: readable ones of sessions that still exist (`known`; null before they are read), bounded; and the readable notes answers. */
export function keptParts(fields: Fields, known: ReadonlySet<string> | null): Fields {
  const live = boundedParts(partsOfFields(fields).filter((p) => !known || known.has(p.session)));
  const keys = new Set([...live.map((p) => partKey(p.session)), ...Object.keys(notesFieldsOf(fields))]);
  return keepFields(fields, (key) => keys.has(key));
}

// ---- the scorecard ---------------------------------------------------------------------------------------------------

/** One version's counts. */
export interface VersionScore {
  version: number;
  /** Parts that finished. */
  parts: number;
  /** Parts whose design was sent back at least once. */
  sentBack: number;
  findings: number;
  rounds: number;
  /** Parts that went to a fallback. */
  fallback: number;
  tokens: number;
  /** Verify claims tried on the version's parts (works and fails), and of them the ones that failed. */
  claimsTried: number;
  claimsFailed: number;
}

/** The headline for an agent's kind, for one version: what the bars draw and the row says. */
export interface Headline {
  /** The number as drawn ("8%", "0.4"); '' for a kind with no measure yet. */
  value: string;
  /** What it is ("of designs sent back", "findings per part"), or the plain sentence for a kind with none. */
  label: string;
  /** The bar's height, 0 to 1 of the largest drawn; null for none. */
  amount: number | null;
  /** The count behind it ("2 of 24"). */
  behind: string;
}

export interface Scorecard {
  agent: string;
  kind: RoleKind;
  /** The version in use. */
  version: number;
  /** Every version with a finished part, and the one in use, oldest first. */
  versions: VersionScore[];
  /** Whether any part finished: without one, the page draws its empty line. */
  started: boolean;
}

const emptyScore = (version: number): VersionScore => ({ version, parts: 0, sentBack: 0, findings: 0, rounds: 0, fallback: 0, tokens: 0, claimsTried: 0, claimsFailed: 0 });

/**
 * One agent's scorecard from its parts: per version, the parts that finished, designs sent back, findings, rounds,
 * fallbacks and tokens. Counts only finished parts for parts done, and every part of the version for what it used.
 */
export function scorecardOf(agent: { id: string; version: number; kind: RoleKind }, parts: readonly AgentPart[]): Scorecard {
  const byVersion = new Map<number, VersionScore>();
  for (const p of parts) {
    if (p.agent !== agent.id) continue;
    const s = byVersion.get(p.version) ?? emptyScore(p.version);
    byVersion.set(p.version, {
      version: p.version,
      parts: s.parts + (p.done ? 1 : 0),
      sentBack: s.sentBack + (p.done && p.sentBack > 0 ? 1 : 0),
      findings: s.findings + p.findings,
      rounds: s.rounds + p.rounds,
      fallback: s.fallback + (p.fallback > 0 ? 1 : 0),
      tokens: s.tokens + p.tokens,
      claimsTried: s.claimsTried + p.claimsTried,
      claimsFailed: s.claimsFailed + p.claimsFailed,
    });
  }
  const finished = [...byVersion.values()].filter((s) => s.parts > 0);
  const current = byVersion.get(agent.version) ?? emptyScore(agent.version);
  const versions = [...finished.filter((s) => s.version !== agent.version), current].sort((a, b) => a.version - b.version);
  return { agent: agent.id, kind: agent.kind, version: agent.version, versions, started: finished.length > 0 };
}

/** Every agent's scorecard, by agent id, from the parts held: worked out once per change (agent-book/service.ts). */
export function scorecardsOf(agents: readonly { id: string; version: number; kind: RoleKind }[], parts: readonly AgentPart[]): Record<string, Scorecard> {
  const byAgent = new Map<string, AgentPart[]>();
  for (const p of parts) byAgent.set(p.agent, [...(byAgent.get(p.agent) ?? []), p]);
  return Object.fromEntries(agents.map((a) => [a.id, scorecardOf(a, byAgent.get(a.id) ?? [])]));
}

const percent = (n: number, of: number): number => Math.round((n / of) * 100);
const oneDecimal = (n: number): string => (Math.round(n * 10) / 10).toString();
/** Findings per part, always with its one decimal ("1.0", "0.4"), as drawn. */
const rate = (n: number): string => n.toFixed(1);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Findings per finished part, or null with none finished. */
export const findingsPerPart = (s: VersionScore): number | null => (s.parts > 0 ? s.findings / s.parts : null);

/** What the headline measures for a kind: one wording for the page, the bars and the Agents list. */
export const HEADLINE_LABEL: Record<RoleKind, string> = { design: 'of designs sent back', build: 'findings per part', review: 'findings per part', verify: 'of claims tried failed' };

/** A version's headline for this kind (design: the share of designs sent back; build and review: findings per part; verify: the share of claims tried that failed). */
export function headlineOf(kind: RoleKind, s: VersionScore): Headline {
  if (kind === 'verify') {
    if (s.claimsTried === 0) return { value: '—', label: HEADLINE_LABEL.verify, amount: null, behind: 'No claim tried' };
    return { value: `${percent(s.claimsFailed, s.claimsTried)}%`, label: HEADLINE_LABEL.verify, amount: s.claimsFailed / s.claimsTried, behind: `${s.claimsFailed} of ${s.claimsTried}` };
  }
  if (s.parts === 0) return { value: '—', label: HEADLINE_LABEL[kind], amount: null, behind: 'No part done' };
  if (kind === 'design') return { value: `${percent(s.sentBack, s.parts)}%`, label: HEADLINE_LABEL.design, amount: s.sentBack / s.parts, behind: `${s.sentBack} of ${s.parts}` };
  return { value: rate(findingsPerPart(s)!), label: HEADLINE_LABEL[kind], amount: findingsPerPart(s), behind: `${plural(s.findings, 'finding', 'findings')} in ${plural(s.parts, 'part', 'parts')}` };
}

/** The version in use, as counted. */
export const currentScore = (card: Scorecard): VersionScore => card.versions.find((s) => s.version === card.version) ?? emptyScore(card.version);

/** The agent's headline in a line (the Agents list): "8% of designs sent back"; '' before any part finished. */
export function headlineText(card: Scorecard | undefined): string {
  if (!card?.started) return '';
  const h = headlineOf(card.kind, currentScore(card));
  return h.value ? `${h.value} ${h.label}` : h.label;
}

/** The bars: the newest SCORE_BARS versions, each its headline with its height against the largest drawn. */
export function scoreBars(card: Scorecard): { version: number; headline: Headline; height: number; current: boolean }[] {
  const shown = card.versions.slice(-SCORE_BARS).map((s) => ({ version: s.version, headline: headlineOf(card.kind, s), current: s.version === card.version }));
  const top = Math.max(0, ...shown.map((b) => b.headline.amount ?? 0));
  return shown.map((b) => ({ ...b, height: top > 0 && b.headline.amount !== null ? b.headline.amount / top : 0 }));
}

/** The table's two columns: the version before the one in use (when it was counted or kept), and the one in use. */
export function scoreColumns(card: Scorecard): VersionScore[] {
  const current = currentScore(card);
  const before = card.versions.filter((s) => s.version < card.version).at(-1);
  return before ? [before, current] : [current];
}

/** The table's rows, worded once. */
export const SCORE_ROWS: readonly { label: string; value: (s: VersionScore) => string }[] = [
  { label: 'Parts done', value: (s) => String(s.parts) },
  { label: 'Designs sent back', value: (s) => String(s.sentBack) },
  { label: 'Findings / part', value: (s) => (findingsPerPart(s) === null ? '—' : rate(findingsPerPart(s)!)) },
  { label: 'Rounds used', value: (s) => String(s.rounds) },
  { label: 'Parts on fallback', value: (s) => String(s.fallback) },
  { label: 'Failed QA claims', value: (s) => (s.claimsTried ? `${s.claimsFailed} of ${s.claimsTried}` : '0') },
  { label: 'Tokens', value: (s) => tokensText(s.tokens) },
];

/** Tokens as the table says them: 234k, 1.2M. */
export function tokensText(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${oneDecimal(n / 1_000_000)}M`;
}
