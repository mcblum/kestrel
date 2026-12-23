// Vault secrets a workflow's command stage asks for: a stage names each environment variable and the Vault secret key it
// is filled from; Kestrel resolves them on the computer that runs the command, from its granted Vault copy and for the
// run's project, and hands them to that command's process only (Factories design, section 15, "Vault secrets for
// command stages"). The definition holds names, never a value; the values never reach the run, its output, a log or
// a notification.

import { Refused } from '../core/refused.ts';
import { holdsKey } from '../projects/project-material-record.ts';

/** At most this many secrets on one command stage. */
export const COMMAND_SECRETS_MAX = 16;

/** The words a definition's author is told (WORKFLOW_FORMAT_WORDS). */
export const COMMAND_SECRETS_WORDS = 'A command stage may carry secrets: { "ENV_NAME": "Vault secret key" }, each filled from Kestrel Vault on the computer that runs it, for the run\'s project, into that command\'s environment only; the computer needs access to the secret, and a secret it cannot read stops the stage with the reason.';

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
// What the command's shell, Kestrel's own command contract or a loader reads: never replaced by a secret.
const RESERVED = new Set(['PATH', 'HOME', 'SHELL', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP', 'PWD', 'LANG', 'TERM', 'NODE_OPTIONS', 'IFS', 'ENV', 'BASH_ENV']);
const RESERVED_PREFIX = /^(KESTREL_|LD_|DYLD_|LC_)/;
// A Vault secret's key, as the Vault itself accepts it (shared/vault.ts: trimmed, 1 to 100 characters). The stage names
// it as JSON data, never in a template, so braces and the like are allowed.
const VAULT_KEY_MAX = 100;

/** A value shorter than this cannot be blanked from output without blanking ordinary text too. */
export const SHORTEST_BLANKED = 4;

/** Why an environment variable name cannot carry a secret, or null when it can. */
export function envNameProblem(name: string): string | null {
  if (!ENV_NAME.test(name)) return `"${name}" is not an environment variable name: capital letters, digits and _, not starting with a digit, at most 64.`;
  if (RESERVED.has(name) || RESERVED_PREFIX.test(name)) return `"${name}" is used by the command's shell or by Kestrel; name the variable something of its own.`;
  return null;
}

/** The reason a Vault secret whose key looks like a credential cannot be named by a workflow. */
export const KEY_SHAPED_NAME = 'This Vault secret\'s key looks like a key or token itself, and a workflow never holds one. Rename the secret in Settings → Workspace → Vault to use it here.';

/** Why a Vault secret key cannot be named by a workflow, or null when it can: the Vault's own rule, and not key-shaped. */
export function vaultKeyProblem(key: string): string | null {
  if (key.length < 1 || key.length > VAULT_KEY_MAX || key.trim() !== key) return `"${key}" is not a Vault secret key: its key as Settings → Vault shows it, at most ${VAULT_KEY_MAX} characters.`;
  return holdsKey(key) ? KEY_SHAPED_NAME : null;
}

/** The refusal when the computer running a command cannot read a secret it names. */
export function secretUnavailable(env: string, key: string, computer: string, project: string): string {
  return `The Vault secret "${key}" (for ${env}) is not available to this run on ${computer}. In Settings → Workspace → Vault, check that it exists, that it is app-wide or includes the project ${project}, and that ${computer} has access to it.`;
}

/**
 * The values of a stage's secrets from a Vault lookup (the running computer's granted copies, for the run's project),
 * environment variable → value; refused, naming the first one, when any cannot be read. Null credentials (no Vault
 * scope on this computer) read nothing.
 */
export function resolveSecrets(named: Record<string, string>, credentials: { byName(name: string): string | undefined } | null,
  computer: string, project: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [env, key] of Object.entries(named)) {
    const value = credentials?.byName(key);
    if (value === undefined) throw new Refused(secretUnavailable(env, key, computer, project));
    values[env] = value;
  }
  return values;
}

/** The words kept instead of a command's output that printed a value too short to blank. */
export const withheldOutput = (env: string): string => `[Output withheld: it printed the value of ${env}, which is too short to blank from it.]`;

/** Output with its secrets blanked, and whether it was withheld whole (a short value appeared in it). */
export interface Blanked { text: string; withheld: boolean }

/**
 * The output with every secret value blanked, so a command that prints one does not carry it into the run's record,
 * its history or a notification. Longer values first, so one that contains another is blanked whole. A value shorter
 * than SHORTEST_BLANKED that appears in it withholds the whole output instead. Apply it to the output as printed,
 * before it is trimmed or cut short (`runScript`'s `secrets`), so no part of a value survives the cut.
 */
export function blankSecrets(output: string, secrets: Record<string, string>): Blanked {
  const blanker = streamBlanker(secrets);
  const text = blanker.write(output) + blanker.end();
  return blanker.withheldBy ? { text: withheldOutput(blanker.withheldBy), withheld: true } : { text, withheld: false };
}

/** `blankSecrets`' text alone. */
export const redactSecrets = (output: string, secrets: Record<string, string>): string => blankSecrets(output, secrets).text;

/** Blanks one output stream as it arrives: what `write` and `end` return holds no part of any value. */
export interface StreamBlanker {
  /** The next piece of the stream; returns what is safe to keep now (a possible start of a value is held back). */
  write(text: string): string;
  /** The stream ended: what was held back, blanked. */
  end(): string;
  /** The variable whose value, too short to blank, appeared in it, so the whole output is withheld; else null. */
  readonly withheldBy: string | null;
}

/**
 * One stretch of text covered by values that match there, overlapping or touching, with whose they are; `told` is the
 * names its marker already gave (a stretch carried over from earlier writes), so it is not marked twice.
 */
interface Covered { start: number; end: number; envs: string[]; told?: string[] }

/**
 * A blanker for one stream (stdout or stderr), so a value is matched where it is contiguous: in its own stream, before
 * the streams are merged and before anything is cut or trimmed. Every place a value matches is covered (the longest at
 * each place), overlapping matches are blanked together as one stretch, and the text from the first place that may
 * still be the start of a value not yet all arrived (or the stretch that place is in) waits for more. At the end of the
 * stream everything left is decided.
 */
export function streamBlanker(secrets: Record<string, string>): StreamBlanker {
  const values = Object.entries(secrets).filter(([, value]) => value.length > 0).sort((a, b) => b[1].length - a[1].length);
  const firsts = new Set(values.map(([, value]) => value[0]));
  const longest = Math.max(0, ...values.map(([, value]) => value.length));
  // What waits is never longer than one value less a character: the raw text from where a value may still be arriving.
  // `carried` is how far into it a stretch already marked reaches, and whose it is; it never holds text.
  let held = '';
  let carried: { end: number; envs: string[] } | null = null;
  let withheldBy: string | null = null;

  const coveredIn = (text: string): Covered[] => {
    const stretches: Covered[] = carried ? [{ start: 0, end: carried.end, envs: [...carried.envs], told: carried.envs }] : [];
    for (let at = 0; at < text.length; at++) {
      if (!firsts.has(text[at]!)) continue;
      const whole = values.find(([, value]) => text.startsWith(value, at));
      if (!whole) continue;
      const end = at + whole[1].length;
      const last = stretches[stretches.length - 1];
      if (last && at <= last.end) {
        last.end = Math.max(last.end, end);
        if (!last.envs.includes(whole[0])) last.envs.push(whole[0]);
      } else stretches.push({ start: at, end, envs: [whole[0]] });
    }
    return stretches;
  };
  // The first place from which what is left is the start of a value that has not all arrived.
  const waitingFrom = (text: string): number => {
    for (let at = Math.max(0, text.length - longest + 1); at < text.length; at++) {
      if (!firsts.has(text[at]!)) continue;
      const rest = text.slice(at);
      if (values.some(([, value]) => value.length > rest.length && value.startsWith(rest))) return at;
    }
    return text.length;
  };
  const marker = (stretch: Covered): string => {
    for (const env of stretch.envs) if ((secrets[env] ?? '').length < SHORTEST_BLANKED) withheldBy ??= env;
    const fresh = stretch.envs.filter((env) => !stretch.told?.includes(env));
    return fresh.length ? `[${fresh.join(', ')} hidden]` : '';
  };
  const scan = (text: string, ended: boolean): string => {
    const stretches = coveredIn(text);
    const before = carried;
    carried = null;
    const waiting = ended ? text.length : waitingFrom(text);
    // A stretch the waiting place is in, or touches, may still grow.
    const growing = ended ? undefined : stretches.find((stretch) => stretch.end >= waiting && stretch.start < waiting);
    // Every value that starts before here has all arrived, so only the text from here on can still change.
    const settled = Math.max(0, text.length - longest + 1);
    let out = '';
    let from = 0;
    for (const stretch of stretches) {
      if (stretch === growing) break;
      if (stretch.end > waiting) break;
      out += text.slice(from, stretch.start) + marker(stretch);
      from = stretch.end;
    }
    if (growing && growing.start < settled) {
      // Mark it now and keep only the unsettled text, with how far the stretch already reaches into it.
      out += text.slice(from, growing.start) + marker(growing);
      held = text.slice(settled);
      carried = { end: growing.end - settled, envs: growing.envs };
      return out;
    }
    const cut = growing ? growing.start : waiting;
    held = text.slice(cut);
    // A carried stretch still growing here starts at 0, and cut with it: what it already reaches stays carried.
    if (growing?.told && before) carried = before;
    return out + text.slice(from, cut);
  };
  return {
    write: (text) => scan(held + text, false),
    end: () => scan(held, true),
    get withheldBy() { return withheldBy; },
  };
}
