// What went wrong at a step of a pull request workflow, sorted by what can be done about it (docs/designs/pr-autopilot.md,
// "The workflow repairs itself"): a temporary problem is tried again, a check that refused is never skipped by itself, a
// missing sign-in is the user's, and anything else is the agent's to look into. What a command printed is kept as data
// with its secrets blanked, before anything is cut. Pure.
import { blankKeyShapes } from '@kestrel/agent-contract/connect';
import { FOLDER_REMOTE, NO_REMOTE } from './choose.ts';

export type FailureKind = 'temporary' | 'sign-in' | 'check' | 'user' | 'other';

/** The hook that refused, bound to its content: a hook changed since is another one. */
export interface HookPrint {
  path: string;
  hash: string;
}

/** A check that refused a push. Only a hook of this computer can be skipped; a host's own check, or Kestrel's rule, cannot. */
export interface RefusedCheck {
  by: 'hook' | 'host' | 'kestrel';
  /** The commit it refused, in full; '' when it is not about one. */
  commit: string;
  hook?: HookPrint;
}

export class CheckRefused extends Error {
  constructor(message: string, readonly check: RefusedCheck, readonly output = '', /** The hook is not the one that refused before: the user is asked at once. */ readonly changed = false) {
    super(message);
  }
}

/** Something that passes by itself, whatever its words. */
export class Passing extends Error {}

/** What the step was allowed to do was taken back while it was at it: no failure, it waits until it is allowed again. */
export class NotAllowed extends Error {}

/** Something only the user can settle, said as it is. */
export class ForTheUser extends Error {}

export interface StepFailure {
  kind: FailureKind;
  /** One line for the card. */
  line: string;
  /** What the command printed, for the agent. */
  detail: string;
  /** The same failure again has the same key: its words without the numbers, ids and times that change. */
  key: string;
  check?: RefusedCheck;
  changed?: true;
}

export const LINE_MAX = 220;
export const DETAIL_MAX = 3_000;

// eslint-disable-next-line no-control-regex
const CONTROL = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const URL_USER = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
/** How secret scanners print what they found. */
const FOUND = /^([ \t|>*-]*(?:secret|match|finding|raw result|raw|value|line content)[ \t]*[:=][ \t]*)\S.*$/gim;
const SECRET_NAME = /(?:TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API_?KEY|PRIVATE_?KEY|CREDENTIAL)/i;
const SHORTEST_VALUE = 8;

/** What a command printed, without its colours and with every secret blanked: tokens, keys, a URL's user, a scanner's finding, and this process's own secret variables. */
export function withoutSecrets(text: string, env: Readonly<Record<string, string | undefined>> = process.env): string {
  let out = text.replace(CONTROL, '').replace(/\r\n?/g, '\n');
  const values = Object.entries(env)
    .flatMap(([name, value]) => (SECRET_NAME.test(name) && value && value.length >= SHORTEST_VALUE ? [value] : []))
    .sort((a, b) => b.length - a.length);
  for (const value of values) out = out.split(value).join('[blanked]');
  return blankKeyShapes(out.replace(PRIVATE_KEY, '[a private key, blanked]').replace(URL_USER, '$1').replace(FOUND, '$1[blanked]'));
}

/** Its beginning and its end, where commands say what they are doing and how it went. */
function clipped(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max / 3);
  return `${text.slice(0, head)}\n[…]\n${text.slice(text.length - (max - head))}`;
}

const oneLine = (text: string, max = LINE_MAX): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

interface CommandError {
  code?: unknown;
  killed?: unknown;
  stderr?: unknown;
  stdout?: unknown;
  cmd?: unknown;
  message?: unknown;
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** What a failed command printed (its errors first), or the error's own words; never the command, which can carry the whole description. */
export function outputOf(error: unknown): string {
  const e = (error ?? {}) as CommandError;
  const printed = [textOf(e.stdout), textOf(e.stderr)].map((s) => s.trim()).filter(Boolean).join('\n');
  if (printed) return printed;
  if (textOf(e.cmd)) return `${textOf(e.cmd).split(' ')[0]} failed and printed nothing${typeof e.code === 'number' ? ` (exit ${e.code})` : ''}.`;
  return error instanceof Error ? error.message : String(error);
}

const TELLING = /^(?:fatal|error|remote|glab|gh|graphql|http|x|!)\b[: ]|failed|refused|denied|not |cannot|could not|unable/i;

/** The line of the output that says what went wrong: the last telling one, else the last. */
export function tellingLine(output: string): string {
  const lines = output.split('\n').map((l) => l.trim()).filter((l) => l && !/^(?:hint:|error: failed to push some refs)/.test(l));
  return lines.findLast((l) => TELLING.test(l)) ?? lines.at(-1) ?? 'It failed without saying why.';
}

const TEMPORARY = [
  /did not answer (?:within|in time)/i,
  /\btimed? ?out\b|\btimeout\b/i,
  /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE|EHOSTUNREACH|ENETUNREACH|EBUSY)\b/,
  /could(?: not|n't) (?:resolve host|connect to)|failed to connect|error connecting to|no such host|connection (?:was )?(?:reset|refused|closed|timed out)|network is (?:unreachable|down)|temporary failure in name resolution/i,
  /unexpected (?:eof|disconnect)|early eof|remote end hung up|tls handshake/i,
  /\bHTTP(?:\/[\d.]+)?:? ?(?:status )?(?:429|5\d\d)\b|returned error: (?:429|5\d\d)\b|\b(?:429 too many requests|500 internal server error|502 bad gateway|503 service unavailable|504 gateway time-?out)\b/i,
  /rate limit|too many requests|temporarily unavailable|try again later/i,
  /\.lock': file exists|unable to create '[^']*\.lock'|cannot lock ref|another git process/i,
  // Looked at again, it is found, or has settled: the open request, the other merge, the host's own reckoning.
  /already exists/i,
  /a merge is already in progress|not ready to merge|(?:base|head) branch was modified|commit or target branch changed/i,
];
const SIGN_IN = /not signed in|auth login|not logged in|no token|401 unauthorized|\bHTTP 401\b|command is not installed|^install glab/i;

/** Whether words say the problem may pass by itself. Never asked of a check that refused: its output can say anything. */
export const readsTemporary = (words: string): boolean => TEMPORARY.some((pattern) => pattern.test(words));

/** The failure's words without what differs from one time to the next. */
const keyOf = (kind: string, line: string): string =>
  `${kind}:${line.toLowerCase().replace(/\b[0-9a-f]{7,64}\b/g, '#').replace(/\d+(?:[.:]\d+)*/g, '#').replace(/\s+/g, ' ').slice(0, 200)}`;

/** A failed step, sorted. */
export function failureOf(error: unknown, env?: Readonly<Record<string, string | undefined>>): StepFailure {
  const clean = (text: string): string => withoutSecrets(text, env);
  const make = (kind: FailureKind, line: string, detail: string, more: Partial<StepFailure> = {}): StepFailure =>
    ({ kind, line: oneLine(clean(line)), detail: clipped(clean(detail), DETAIL_MAX), key: keyOf(kind, oneLine(clean(line))), ...more });
  if (error instanceof CheckRefused) return make('check', error.message, error.output || error.message, { check: error.check, ...(error.changed ? { changed: true as const } : {}) });
  if (error instanceof Passing) return make('temporary', error.message, error.message);
  if (error instanceof ForTheUser) return make('user', error.message, error.message);
  const e = (error ?? {}) as CommandError;
  const output = outputOf(error);
  // Never the agent's: it would have to choose where the user's code is published.
  if (output === NO_REMOTE || output === FOLDER_REMOTE) return make('user', `${output}. Add a remote on GitHub or GitLab, then try again.`, output);
  if (e.code === 'ENOENT' && textOf((e as { path?: unknown }).path)) return make('sign-in', `The ${textOf((e as { path?: unknown }).path)} command is not installed (or not on Kestrel’s PATH).`, output);
  if (e.killed === true) return make('temporary', `${textOf(e.cmd).split(' ')[0] || 'The command'} did not answer in time.`, output);
  const line = tellingLine(output);
  if (SIGN_IN.test(output)) return make('sign-in', line, output);
  return make(readsTemporary(output) ? 'temporary' : 'other', line, output);
}
