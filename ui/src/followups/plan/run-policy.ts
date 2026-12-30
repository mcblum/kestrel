// What the orchestrator of a run may do, in words: its policy (@kestrel/factories followup-run-policy.ts) as the plan
// shows it before Start and the Instructions view after. The words of a choice are the same where it is read and where it
// is made. What changes is asked of the server; nothing here decides what may be done. Pure.
import type { HostTerms, RunAuthority, RunInstructions, RunPolicy } from '@kestrel/agent-contract/core';
import type { PlanLayout, PolicyChange } from '@kestrel/factories';

export type PolicyPart = keyof PolicyChange;

export interface PolicyChoice {
  value: string;
  label: string;
  set: PolicyChange;
}

export interface PolicyLine {
  part: PolicyPart;
  label: string;
  choices: readonly PolicyChoice[];
  value: string;
  /** What it says when it is only read, where that is more than the choice. */
  says: string;
  /** Why it cannot be chosen now. */
  off: string | null;
  /** The user's own words that ask for it. */
  because: string | null;
  /** What the instructions were read as, where that is another choice. */
  read: string | null;
  /** It lets agents reach outside the user's computers. */
  isAuthority: boolean;
}

const YES = 'yes';
const NO = 'no';

/** The policy a line at a time, in the order things happen. `tracks`: how many the work chosen is in. */
export function policyLines(policy: RunPolicy, terms: HostTerms, tracks: number): PolicyLine[] {
  const readAs = (part: 'orchestrators' | 'combine', choices: readonly PolicyChoice[]): string | null =>
    policy.read && policy.read[part] !== policy[part] ? choices.find((c) => c.value === policy.read![part])?.label ?? null : null;
  const pick = (part: 'orchestrators' | 'combine', label: string, run: string, track: string, more: string | null = null): PolicyLine => {
    const [first, value] = part === 'orchestrators' ? ['run', policy.orchestrators] : ['repository', policy.combine];
    const choices = [{ value: first!, label: run, set: { [part]: first } }, { value: 'track', label: track, set: { [part]: 'track' } }];
    return { part, label, choices, value, says: value === 'track' ? more ?? track : run, off: null, because: null, read: readAs(part, choices), isAuthority: false };
  };
  const flag = (part: 'review' | RunAuthority, label: string, yes: string, no: string, off: string | null = null): PolicyLine => ({
    part, label, choices: [{ value: NO, label: no, set: { [part]: false } }, { value: YES, label: yes, set: { [part]: true } }], read: policy.read && policy.read[part] !== policy[part] ? (policy.read[part] ? yes : no) : null, value: policy[part] ? YES : NO, says: policy[part] ? yes : no, off,
    because: part === 'review' || !policy[part] ? null : policy.because?.[part] ?? null, isAuthority: part !== 'review' && policy[part],
  });
  return [
    pick('orchestrators', 'Orchestration', 'One orchestrator for the run', 'One orchestrator per track', tracks > 1 ? `${tracks} orchestrators · One per track` : null),
    pick('combine', 'Combine', 'One branch per repository across all tracks', 'One branch per repository in each track'),
    flag('review', 'Review', 'Run checks and review the combined changes', 'Run checks without a review'),
    flag('open', `${terms.longTitle}s`, `Open automatically${policy.review ? ' after review' : ''}`, `Ask before opening ${terms.long.startsWith('m') ? 'an' : 'a'} ${terms.short}`),
    flag('autopilot', 'Autopilot', 'Watch CI and fix what fails', 'Off', policy.open ? null : `It looks after ${terms.plural} that Kestrel opens itself.`),
    flag('merge', 'Merge', 'Allowed without asking again', 'No permission to merge', policy.autopilot ? null : 'Only Autopilot merges by itself.'),
  ];
}

/** How the settings stand to what the instructions were read as, for the user to know: both hold as they are. Null when a plan does not say what was read. */
export function differsWords(policy: RunPolicy, lines: readonly PolicyLine[]): string | null {
  if (!policy.read) return null;
  const n = lines.filter((l) => l.read !== null).length;
  return n === 0 ? 'Matches the instructions' : n === 1 ? '1 setting differs from the instructions' : `${n} settings differ from the instructions`;
}

/** What starting lets agents do without asking; null when it lets them do nothing of the kind. */
export function grantWords(policy: RunPolicy | undefined, terms: HostTerms, isGranted: boolean): string | null {
  if (!policy?.open) return null;
  const does = policy.merge ? `push branches, open ${terms.plural} and merge them when checks pass` : policy.autopilot ? `push branches, open ${terms.plural} and push fixes to them` : `push branches and open ${terms.plural}`;
  return `${isGranted ? 'These agents can' : 'Starting this run lets agents'} ${does} without asking you again.`;
}

/** The words of the button that confirms work: what else it allows is in them. */
export function startLabel(policy: RunPolicy | undefined, terms: HostTerms, isRunning: boolean): string {
  if (isRunning) return 'Add selected';
  if (!policy?.open) return 'Start selected';
  return policy.merge ? 'Start and allow automatic merges' : `Start and allow opening ${terms.short}s`;
}

export const INSTRUCTIONS_FROM: Record<RunInstructions['from'], string> = { run: 'This run only', default: 'Your default', 'built-in': 'Kestrel default' };

const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
/** What Start sets going, counted: the tracks and steps with work chosen, and who orchestrates them. */
export function planCounts(layout: PlanLayout, policy: RunPolicy | undefined): string {
  const boxes = layout.tracks.flatMap((t) => t.boxes).filter((b) => b.items.some((i) => !i.locked && i.pick === 'on'));
  const tracks = new Set(boxes.map((b) => b.track)).size;
  const sessions = boxes.filter((b) => b.by === 'session').length;
  return [count(tracks, 'track'), ...(policy ? [count(policy.orchestrators === 'track' ? tracks : 1, 'orchestrator')] : []), count(sessions, 'worker session')].join(' · ');
}
