// The account's MCP servers across its computers (docs/designs/mcp-servers.md, section 18): the server book's part of
// book-sync.ts. agent-contract's mcp-account.ts has the fields and what travels; mcp-servers/account-book.ts is where this
// computer keeps them. No secret value is ever in the book, and a server kept on this computer (for a project off Kestrel
// Connect, or with a key in its own text) never leaves it.
import { incomingServers, MCP_LIST, mcpLabel, outgoingServers, withoutGone } from '@kestrel/agent-contract/connect';
import type { Fields } from '@kestrel/agent-contract/sidebar';
import type { McpServerStore } from '../../mcp-servers/store.ts';
import type { ProjectNames } from '../../shared/account-settings.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';

export interface McpSource {
  /** Takes in what changed beside the book, a project gone off Kestrel Connect first of all, before a pass reads it. */
  settle(keptOff: readonly string[]): Promise<void>;
  book: { book(): Promise<Fields>; saveBook(fields: Fields, read: Fields): Promise<void>; onOwnChange(listener: () => void): () => void };
  names(): Promise<ProjectNames>;
  /** Told after every change of the list, here or from the account. */
  onChange(listener: () => void): () => void;
}

interface McpContext {
  desk: string;
  keptOff: ReadonlySet<string>;
}

export function mcpSource(store: McpServerStore, names: () => Promise<ProjectNames>): McpSource {
  return { ...store.synced(), names, onChange: (listener) => store.book.onChange(listener) };
}

export function mcpPart(source: McpSource): BookPart<McpContext> {
  return {
    name: 'mcp-sync',
    what: 'the MCP servers',
    list: MCP_LIST,
    label: mcpLabel,
    kind: MCP_LIST,
    book: source.book,
    context: async (desk, keptOff) => {
      await source.settle(keptOff);
      const names = await source.names();
      return { desk: desk.id, keptOff: new Set(keptOff.flatMap((id) => names.scopeOf(id) ?? [])) };
    },
    outgoing: (book, { desk, keptOff }) => outgoingServers(book, desk, keptOff),
    incoming: (fields, { desk }) => incomingServers(fields, desk),
    kept: (book) => withoutGone(book),
    sessions: async () => new Set(),
  };
}

export class McpSync extends BookSync<McpContext> {
  constructor(deps: BookSyncDeps & { source: McpSource }) {
    super(mcpPart(deps.source), deps);
  }
}
