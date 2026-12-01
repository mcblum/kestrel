// Bearings' settings (docs/designs/bearings.md, sections 6 and 16): whether it is on, its scope, the model choices and
// the numbers. One small record, stored behind one interface (bearings/settings-store.ts) so that stage 5 can move it
// onto the arrangement's `b|set|<name>` fields without the callers changing. Pure.
import { DEFAULT_BEARINGS_LIMITS, sanitizeBearingsLimits, type BearingsLimits } from './bearings-limits.ts';

export interface BearingsSettings {
  on: boolean;
  /**
   * The scope, one value (section 6, "When it runs"): sessions active at or after it are read, and a session never read
   * before is read from its first turn that started at or after it. Switching on sets it to then; "Read earlier
   * sessions" moves it back; Stop puts it back to now. Null while Bearings has never been switched on.
   */
  since: number | null;
  /** When Bearings was last switched on: a scope earlier than this is a backfill. */
  onAt: number | null;
  /** Imported sessions not continued are read too: ticked in the backfill's confirmation, cleared by Stop. */
  includeImported: boolean;
  /** Reading: Automatic (null) or one of the user's model presets, by id. */
  reading: string | null;
  /** Placing and summarising (stages 2 and 3): Automatic (null) or a preset id. */
  placing: string | null;
  limits: BearingsLimits;
}

/** Why Codex answers no Bearings ask: the same words in Settings → Bearings and in its refusal (agents/side-ask.ts). */
export const CODEX_LEFT_OUT = 'Codex is left out: it cannot answer without access to files.';

export const DEFAULT_BEARINGS_SETTINGS: BearingsSettings = { on: false, since: null, onAt: null, includeImported: false, reading: null, placing: null, limits: DEFAULT_BEARINGS_LIMITS };

/** How far back "Read earlier sessions" may go. */
export const BACKFILL_CHOICES = ['7', '30', '90', 'all'] as const;
export type BackfillChoice = (typeof BACKFILL_CHOICES)[number];

export const isBackfillChoice = (v: unknown): v is BackfillChoice => typeof v === 'string' && (BACKFILL_CHOICES as readonly string[]).includes(v);

/** The scope a backfill choice gives, counted back from `now`. "Everything" is the start of time. */
export const sinceOf = (choice: BackfillChoice, now: number): number => (choice === 'all' ? 0 : now - Number(choice) * 86_400_000);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const id = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : null);

/** A stored record made safe: what cannot be read is its default. */
export function sanitizeBearingsSettings(raw: unknown): BearingsSettings {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_BEARINGS_SETTINGS;
  const v = raw as Record<string, unknown>;
  return {
    on: v.on === true,
    since: num(v.since),
    onAt: num(v.onAt),
    includeImported: v.includeImported === true,
    reading: id(v.reading),
    placing: id(v.placing),
    limits: sanitizeBearingsLimits(v.limits),
  };
}
