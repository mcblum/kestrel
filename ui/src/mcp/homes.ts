// The warning beside a command or its arguments that a path is in one computer's user folder and another is to run it
// (docs/designs/mcp-servers.md, section 8). The rule is agent-contract's mcp-homes.ts. Pure, so tests import it.
import type { ForeignPath, McpComputer } from '@kestrel/agent-contract/connect';
import { joined } from './rules.ts';

export interface HomeWarning { title: string; text: string }

/** What to say of the paths in `where`; null when every computer chosen may have them. One that has not told its user folder is not named. */
export function homeWarning(paths: readonly ForeignPath[], where: ForeignPath['where'], computers: readonly McpComputer[]): HomeWarning | null {
  const found = paths.filter((p) => p.where === where);
  if (!found.length) return null;
  const named = (ids: readonly string[]) => computers.filter((c) => ids.includes(c.id)).map((c) => c.name);
  const lacking = named(found.map((p) => p.computer)), owners = named(found.flatMap((p) => p.owners));
  const distinct = new Set(found.map((p) => p.path));
  const [is, it] = distinct.size > 1 ? ['These paths are', 'them'] : ['This path is', 'it'];
  const title = `${is} in ${owners.length ? `${joined(owners.map((n) => `${n}’s`))} user folder${owners.length > 1 ? 's' : ''}` : 'one person’s user folder'}`;
  const program = found[0]!.path.split(/[/\\]/).filter(Boolean).at(-1)!;
  const better = where === 'command' ? `Use ${program} if it’s on each computer’s PATH` : `Use a folder every computer has`;
  return { title, text: `${joined(lacking)} may not find ${it}. ${better}${owners.length ? `, or run only on ${joined(owners)}` : ''}.` };
}
