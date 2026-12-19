// `kestrel node cleanup` (worker-nodes.md 17.5): the node's part. The same pass the node runs by itself
// (cleanup/auto.ts), forced past the switch for this kind of computer because the person at the node asked, a dry run
// unless `--yes`, and with `--all-safe` whatever the idle age. Every worktree on disk is listed with its size, why it
// is suggested (`staleReason`) and what the pass did or would do with it; the words are made here, from the pass's
// outcome and the Storage page's list.
import type { NodeCleanupArgs } from '@kestrel/agent-contract/shared/node-commands';
import { reasonText, type WorktreeRow } from '@kestrel/agent-contract/shared/stale-worktrees';
import type { AutoCleanup, CleanupOutcome } from './auto.ts';

type Row = Pick<WorktreeRow, 'sessionId' | 'title' | 'bytes' | 'reason' | 'lastActivityAt'>;

/** What happened, or would, to one worktree. */
function verdict(id: string, row: Row | undefined, outcome: CleanupOutcome, args: NodeCleanupArgs): string {
  if (outcome.removed.includes(id)) return args.yes ? 'removed.' : 'would be removed.';
  const failed = outcome.failed.find((f) => f.sessionId === id);
  if (failed) return `could not be removed. ${failed.reason}`;
  const kept = outcome.kept.find((k) => k.sessionId === id);
  if (kept) return kept.why;
  return row?.reason ? 'Kept: a session is working in it.' : 'Kept: it was used recently. --all-safe removes it when its work is safe elsewhere.';
}

/** What the terminal prints. `rows`: the worktrees on disk (the Storage page's list); `titleOf` names a session missing from it. Pure. */
export function cleanupReport(outcome: CleanupOutcome, args: NodeCleanupArgs, rows: readonly Row[], titleOf: (sessionId: string) => string, sizeOf: (bytes: number) => string, now: number): string {
  const byId = new Map(rows.map((r) => [r.sessionId, r]));
  const ids = [...new Set([...rows.map((r) => r.sessionId), ...outcome.removed, ...outcome.failed.map((f) => f.sessionId), ...outcome.kept.map((k) => k.sessionId)])];
  const lines = ids.map((id) => {
    const row = byId.get(id);
    const facts = row ? [row.bytes === null ? null : sizeOf(row.bytes), row.reason ? reasonText(row.reason, now, row.lastActivityAt) : null].filter(Boolean).join(', ') : '';
    return `${row?.title ?? titleOf(id)}${facts ? ` (${facts})` : ''}: ${verdict(id, row, outcome, args)}`;
  });
  if (lines.length === 0) return 'There are no worktrees on this node.';
  if (outcome.removed.length === 0) lines.push(args.allSafe ? 'No worktree here is safe to remove.' : 'No worktree here is safe to remove yet.');
  else if (!args.yes) lines.push('Nothing was removed. Run "kestrel node cleanup --yes" to remove them; each branch is kept, and a reply to the session checks its worktree out again.');
  if (args.yes && outcome.freedBytes) lines.push(`Freed ${sizeOf(outcome.freedBytes)}.`);
  return lines.join('\n');
}

export interface NodeCleanupDeps {
  cleanup: AutoCleanup;
  /** What the low-disk pass would drop of artifacts first (a dry run, kestrel-artifacts.md section 9); absent: nothing said. */
  artifacts?(): Promise<{ versions: number; bytes: number }>;
  rows(): Promise<readonly Row[]>;
  titleOf(sessionId: string): string;
  sizeOf(bytes: number): string;
  now(): number;
}

/**
 * The artifacts line: the local pieces the low-disk pass may drop first, because Kestrel Connect holds them and they
 * download again when wanted. Only that pass drops them (when the disk is very low); this command only says so. Pure.
 */
export function artifactsLine(would: { versions: number; bytes: number } | null, sizeOf: (bytes: number) => string): string | null {
  if (!would?.versions) return null;
  const count = would.versions === 1 ? '1 artifact version' : `${would.versions} artifact versions`;
  return `Artifacts: ${count} (${sizeOf(would.bytes)}) here are also on Kestrel Connect. When the disk is very low Kestrel drops these first and downloads them again when they are opened; nothing that is only here is dropped.`;
}

export async function nodeCleanup(deps: NodeCleanupDeps, args: NodeCleanupArgs): Promise<string> {
  const outcome = await deps.cleanup.now({ ignoreIdle: args.allSafe, force: true, untilFree: false, dryRun: !args.yes });
  const report = cleanupReport(outcome, args, await deps.rows(), deps.titleOf, deps.sizeOf, deps.now());
  const line = artifactsLine(deps.artifacts ? await deps.artifacts().catch(() => null) : null, deps.sizeOf);
  return line ? `${report}\n${line}` : report;
}
