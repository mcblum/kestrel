// One server for the copies of it on several computers (docs/designs/mcp-servers.md, section 8), as a window asks it: each
// computer checks its own copies and has the server stand for them (found.ts `cover`). One that could not is said, with
// why, and its copies are offered there as before; asking again is safe.
import { unknownThere, type ConnectOp, type McpCoverAnswer, type McpFoundRef } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { NotAnswered } from '@kestrel/held';
import type { FoundServers } from './found.ts';
import type { McpServerStore } from './store.ts';

export interface CopyAt extends McpFoundRef { computer: string }
export interface CoverResult {
  covered: { computer: string; key: string }[];
  left: { computer: string; key: string; reason: string }[];
  /** Values the server has none of where it runs, by name. */
  missing: { computer: string; key: string }[];
}

export interface CoverDeps {
  store: McpServerStore;
  found: FoundServers;
  perform(op: ConnectOp, args: Record<string, unknown>, at: string, timeoutMs?: number): Promise<unknown>;
  /** How long a computer may take to read of a server just added; shorter in tests. */
  readWithinMs?: number;
}

const READ_WITHIN_MS = 15_000;
const ASK_AGAIN_MS = 500;
const ANSWER_WITHIN_MS = 10_000;

/** Copies as a window names them, checked. */
export function copiesOf(raw: unknown): CopyAt[] {
  if (!Array.isArray(raw)) throw new Refused('Say which copies, each by its computer and entry.');
  return raw.map((c: unknown): CopyAt => {
    const { computer, key, seen } = (typeof c === 'object' && c !== null ? c : {}) as Record<string, unknown>;
    if (typeof computer !== 'string' || typeof key !== 'string' || typeof seen !== 'string') throw new Refused('Say which copies, each by its computer and entry.');
    return { computer, key, seen };
  });
}

/** The server as it was shown (`McpVersionView.pin`): no computer settles copies for another version of it. */
export interface Pinned { id: string; pin: string }

/** `run`: the computers that are to run the server too, of those that have a copy. */
export async function coverCopies(deps: CoverDeps, { id, pin }: Pinned, copies: readonly CopyAt[], run: readonly string[]): Promise<CoverResult> {
  const names = new Map((await deps.store.account()).computers.map((c) => [c.id, c.name]));
  const results = await Promise.all([...new Set(copies.map((c) => c.computer))].map((computer) =>
    coverOn(deps, { id, pin }, computer, copies.filter((c) => c.computer === computer).map(({ key, seen }) => ({ key, seen })), run.includes(computer), names.get(computer) ?? 'That computer')));
  return { covered: results.flatMap((r) => r.covered), left: results.flatMap((r) => r.left), missing: results.flatMap((r) => r.missing) };
}

async function coverOn({ store, found, perform, readWithinMs = READ_WITHIN_MS }: CoverDeps, server: Pinned, computer: string, copies: McpFoundRef[], isRun: boolean, there: string): Promise<CoverResult> {
  const none = (reason: string): CoverResult => ({ covered: [], left: copies.map(({ key }) => ({ computer, key, reason })), missing: [] });
  const args = { ...server, copies, ...(isRun ? { run: true as const } : {}) };
  const until = Date.now() + readWithinMs;
  for (;;) {
    let answer: McpCoverAnswer;
    try {
      answer = computer === store.me() ? await found.cover(args, null) : asCoverAnswer(await perform('mcp.cover', args, computer, ANSWER_WITHIN_MS));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (unknownThere('mcp.cover', error.message)) return none(`${there} runs an older Kestrel. Update Kestrel there first.`);
      if (error instanceof NotAnswered) return none(error.late ? `${there} did not answer in time. Rescan to see whether it was done.` : `${there} is offline. Try again when it is connected.`);
      return none(error.message);
    }
    if (answer.state === 'covered') {
      return { covered: answer.covered.map((key) => ({ computer, key })), left: answer.refused.map((r) => ({ computer, ...r })), missing: answer.missing.map((key) => ({ computer, key })) };
    }
    if (Date.now() >= until) return none(`${there} does not have this server as it was shown yet. Rescan, then try again.`);
    await new Promise((resolve) => setTimeout(resolve, Math.min(ASK_AGAIN_MS, readWithinMs)));
  }
}

function asCoverAnswer(raw: unknown): McpCoverAnswer {
  const { state, covered, refused, missing } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (state !== 'covered') return { state: 'syncing' };
  const texts = (list: unknown): string[] => (Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  return { state, covered: texts(covered), missing: texts(missing), refused: (Array.isArray(refused) ? refused : []).flatMap((r: { key?: unknown; reason?: unknown } | null) => (typeof r?.key === 'string' && typeof r.reason === 'string' ? [{ key: r.key, reason: r.reason }] : [])) };
}
