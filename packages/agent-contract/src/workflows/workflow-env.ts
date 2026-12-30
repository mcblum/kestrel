// A command stage's `env` (workflow-stage-actions design, sections 6.1 and 8.6): environment variables filled from the
// run by `{{ref}}`, the only way a value reaches a command besides the files it already reads. A value is never written
// into the command's text, where the shell would read it as code. Pure and browser-safe.
import { holdsKey } from '../projects/project-material-record.ts';
import { envNameProblem } from './command-secrets.ts';
import type { Field } from './workflow-fields.ts';
import { artifactUrlStages, filledText, refsIn, textRefsProblem, type TextSource } from './workflow-steps.ts';
import type { StageKind } from './workflow.ts';

/** At most this many variables on one command. */
export const COMMAND_ENV_MAX = 16;
/** The longest text one variable is written as, before its references are filled in. */
export const COMMAND_ENV_TEXT_MAX = 2_000;

export type EnvRead = { ok: true; env?: Record<string, string> } | { ok: false; problem: string; path: string };

/** A stage's `env` read, or the problem with its place; its references are checked by `envRefsProblem`. */
export function readEnv(raw: unknown, where: string, kind: StageKind, secrets: Readonly<Record<string, string>> | undefined): EnvRead {
  if (raw === undefined || raw === null) return { ok: true };
  const at = `${where}.env`;
  const no = (path: string, what: string): EnvRead => ({ ok: false, problem: `${path}: ${what}`, path });
  if (kind !== 'command') return no(at, 'only a command stage has environment variables; an agent is given the run\'s values as data in its opening.');
  if (typeof raw !== 'object' || Array.isArray(raw)) return no(at, 'write it as { "NAME": "text, which may use {{ref}}" }.');
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) return { ok: true };
  if (entries.length > COMMAND_ENV_MAX) return no(at, `at most ${COMMAND_ENV_MAX} variables on one stage.`);
  const env: Record<string, string> = {};
  for (const [name, text] of entries) {
    const problem = envNameProblem(name);
    if (problem) return no(`${at}.${name}`, problem);
    if (secrets && name in secrets) return no(`${at}.${name}`, 'the stage\'s secrets already fill this variable.');
    if (typeof text !== 'string') return no(`${at}.${name}`, 'write it as text, in quotes.');
    if (text.length > COMMAND_ENV_TEXT_MAX) return no(`${at}.${name}`, `at most ${COMMAND_ENV_TEXT_MAX} characters (it has ${text.length}).`);
    if (text.includes('\0')) return no(`${at}.${name}`, 'an environment variable cannot hold a NUL character.');
    if (holdsKey(text)) return no(`${at}.${name}`, 'it looks like it holds a secret (a key or a token). A workflow never holds one: name a Vault secret in "secrets" instead.');
    env[name] = text;
  }
  return { ok: true, env };
}

/**
 * Why a variable's references cannot be used, or null: what a text's may be (`textRefsProblem`), but nothing of the
 * stage itself, which has not run yet, and no artifact link, which opens a page for a person.
 */
export function envRefsProblem(id: string, text: string, stages: ReadonlySet<string>, scope: ReadonlyMap<string, Field>): string | null {
  const own = refsIn(text).find((ref) => ref.startsWith(`${id}.`));
  if (own) return `"{{${own}}}" is what this stage itself comes to, which is known only once it has run.`;
  const link = artifactUrlStages([text], { declared: new Set(scope.keys()) })[0];
  if (link && stages.has(link)) return `"{{${link}.artifactUrl}}" is a link for a person to open. Name the artifact in the stage's "artifacts" to be given its file.`;
  return textRefsProblem(text, stages, scope);
}

/**
 * Why a command's text cannot be saved, or null: a `{{ref}}` that names something of the run. Any other `{{…}}` is the
 * command's own (`docker ps --format '{{.Names}}'`) and is left alone, as it always was.
 */
export function commandRefProblem(command: string, stages: ReadonlySet<string>, scope: ReadonlyMap<string, Field>): string | null {
  const ref = refsIn(command).find((r) => scope.has(r) || (r.includes('.') && (r.startsWith('run.') || stages.has(r.split('.')[0]!))));
  return ref ? `"{{${ref}}}" is not filled in here: a value reaches a command through "env", never in its text. Write "env": { "NAME": "{{${ref}}}" } and use "$NAME" in the command.` : null;
}

/** A command's variables filled in, or why one may not be: it came out with a key shape. */
export function filledEnv(env: Readonly<Record<string, string>> | undefined, from: TextSource): { ok: true; vars: Record<string, string> } | { ok: false; problem: string } {
  const vars: Record<string, string> = {};
  for (const [name, text] of Object.entries(env ?? {})) {
    const value = filledText(text, from).replaceAll('\0', '');
    if (holdsKey(value)) return { ok: false, problem: `${name} came out looking like it holds a secret (a key or a token), so the command did not run. Name a Vault secret in the stage's "secrets" instead.` };
    vars[name] = value;
  }
  return { ok: true, vars };
}

/** `env` in the format's words (`WORKFLOW_FORMAT_WORDS`). */
export const COMMAND_ENV_WORDS = `A command stage may carry env: { "NAME": "text, which may use {{ref}} as a step's text does" }, at most ${COMMAND_ENV_MAX}, each value cut to 1,000 characters. Read it as "$NAME" (%NAME% on Windows), quoted. This is the only way a value reaches a command besides its files: a {{ref}} inside the command's own text is refused.`;
