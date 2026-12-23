// The artifacts a workflow's command stage names (docs/designs/kestrel-artifacts.md, section 8): names of the factory's
// artifacts, written into the command's private scratch folder before it runs, with `KESTREL_ARTIFACTS_DIR` naming the
// folder. Naming one in a definition holds it: a run never changes what it may run. Pure; the parser (shared/workflow.ts)
// calls `commandArtifactsProblem`, the runner `artifactsUnavailable`.
import { artifactNameKey, artifactNameProblem } from '../artifacts/artifacts.ts';

/** At most this many artifacts on one command stage. */
export const COMMAND_ARTIFACTS_MAX = 16;

/** The words a definition's author is told (WORKFLOW_FORMAT_WORDS). */
export const COMMAND_ARTIFACTS_WORDS = `A command stage may carry artifacts: ["triage.sh", "rules.json"], names of the factory's artifacts (at most ${COMMAND_ARTIFACTS_MAX}), each written into a private folder before the command runs, named by KESTREL_ARTIFACTS_DIR, executable when it may be run; a run keeps the versions it started with, and naming an artifact holds it, so no run can change it. A command saves what it makes with kestrel artifacts put <name> <file>.`;

/** The names a stage carries, as the parser keeps them: trimmed, in the order given. */
export type CommandArtifacts = readonly string[];

/** Why `value` cannot be a stage's artifacts, or null; with `names`, what to keep. */
export function commandArtifactsOf(value: unknown): { names: string[] } | { problem: string; at?: number } {
  if (!Array.isArray(value)) return { problem: 'write it as a list of the factory\'s artifact names, such as ["triage.sh"].' };
  if (value.length > COMMAND_ARTIFACTS_MAX) return { problem: `at most ${COMMAND_ARTIFACTS_MAX} artifacts on one stage.` };
  const names: string[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of value.entries()) {
    const problem = artifactNameProblem(raw);
    if (problem) return { problem, at: index };
    const name = (raw as string).trim();
    const key = artifactNameKey(name);
    if (seen.has(key)) return { problem: `“${name}” is named twice.`, at: index };
    seen.add(key);
    names.push(name);
  }
  return { names };
}

/** Every artifact name a definition's stages carry, by name key (each with the name as first written). */
export function namedArtifacts(stages: Readonly<Record<string, { artifacts?: CommandArtifacts }>>): Map<string, string> {
  const named = new Map<string, string>();
  for (const stage of Object.values(stages)) for (const name of stage.artifacts ?? []) if (!named.has(artifactNameKey(name))) named.set(artifactNameKey(name), name);
  return named;
}

/** The pinned version of one artifact a run keeps: written when it starts and used throughout (section 8). */
export interface PinnedArtifact {
  /** The artifact's id, or null when the factory had none with this name when the run started. */
  artifact: string | null;
  /** The version in use then, by id. */
  version: string | null;
  /** Its number ("Version 2"), for the run's page. */
  number: number | null;
}

/** A run's kept versions read back (`asRun`), bounded and checked; nothing when there are none. */
export function pinnedArtifactsOf(raw: unknown): { artifacts?: Record<string, PinnedArtifact> } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const id = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 100 ? v : null);
  const out: Record<string, PinnedArtifact> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>).slice(0, COMMAND_ARTIFACTS_MAX * 8)) {
    if (artifactNameProblem(name) || !value || typeof value !== 'object') continue;
    const p = value as Record<string, unknown>;
    const number = typeof p.number === 'number' && Number.isSafeInteger(p.number) && p.number > 0 ? p.number : null;
    out[name] = { artifact: id(p.artifact), version: id(p.version), number };
  }
  return Object.keys(out).length ? { artifacts: out } : {};
}

/** The refusal that stops a stage before its command runs, naming the artifact and the computer (section 8). */
export const artifactsUnavailable = {
  none: (name: string, factory: string) => `The stage needs the artifact “${name}”, and ${factory} has no artifact by that name. Add it to the factory's artifacts, then try the stage again.`,
  removed: (name: string) => `The stage needs the artifact “${name}”, which was removed. Restore it from Artifacts, then try the stage again.`,
  missing: (name: string, version: number | null, computer: string, why: string) => `The stage needs ${version ? `version ${version} of ` : ''}“${name}”, which cannot be supplied on ${computer}: ${why}`,
  noStore: 'Kestrel Artifacts is unavailable on this computer, so the stage\'s artifacts cannot be supplied.',
  factoriesOff: 'The stage names artifacts, which are the factory\'s, and Factories is switched off.',
  noFactory: 'The stage names artifacts, but its run is in no factory, and command stage artifacts are a factory\'s.',
} as const;

/** The folder a command stage's artifacts are written into, under its private scratch folder. */
export const ARTIFACTS_FOLDER = 'artifacts';
