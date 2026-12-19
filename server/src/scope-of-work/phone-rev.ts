// Which out-of-scope lines a phone was shown (`PhoneScope.outOfScopeRev`): it sends the mark back with an edit, and one
// made from lines that changed since is refused (`ScopeBook.phoneOutOfScope`). A SHA-256 of the shown lines in order, so
// two different lists never pass for one another (a short checksum can collide: review, 2026-12-17). Not a secret and
// not a checksum of anything withheld: only the lines a phone is shown go into it. Server-only (Node's crypto); the
// shared rules take it as an argument.
import { createHash } from 'node:crypto';
import { phoneShowsLine } from '@kestrel/agent-contract/shared/scope-of-work';

export function outOfScopeRev(lines: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(lines.filter(phoneShowsLine))).digest('base64url');
}
