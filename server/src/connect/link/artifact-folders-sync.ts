// The Artifacts folders made by hand across the account's computers (docs/designs/kestrel-artifacts.md, section 21): their
// part of book-sync.ts, one sealed record per computer (`artifact-folders|<machine id>`) merged per folder, the later change
// winning. artifacts/folder-book.ts has the fields. A folder follows its owner as its artifacts do: one of a project, a
// factory or the account that is kept off Kestrel Connect stays here, its removal and its new name too; one the account
// was given before is taken back from every computer (folder-book.ts, `foldersSettled`).
import { scopeKey, type ArtifactScope } from '@kestrel/agent-contract/artifacts';
import { foldersArriving, foldersSettled, foldersTravelling, scopesIn, type ArtifactFolderBook, type FolderExchange } from '../../artifacts/folder-book.ts';
import { BookSync, type BookPart, type BookSyncDeps } from './book-sync.ts';

export const ARTIFACT_FOLDERS_LIST = 'artifact-folders';
export const artifactFoldersLabel = (machineId: string): string => `artifact-folders|${machineId}`;

export interface ArtifactFoldersSource {
  book: Pick<ArtifactFolderBook, 'book' | 'saveBook' | 'onOwnChange' | 'useAccount' | 'settle'>;
  /** The account signed in to; null when nobody is. */
  account(): string | null;
  /** Whether what belongs to `scope` is kept off Kestrel Connect, as its artifacts are. */
  keptOff(scope: ArtifactScope): Promise<boolean>;
}

/** The context says which owners are shared and which are kept off, so one the pass did not look at is withheld, never sent. */
export function artifactFoldersPart(source: ArtifactFoldersSource): BookPart<FolderExchange> {
  return {
    name: 'artifact-folders-sync',
    what: 'the Artifacts folders',
    list: ARTIFACT_FOLDERS_LIST,
    label: artifactFoldersLabel,
    kind: 'artifact-folders',
    book: source.book,
    context: async () => {
      const account = source.account();
      if (account !== null) await source.book.useAccount(account);
      const shared = new Set<string>();
      const keptOff = new Set<string>();
      for (const scope of scopesIn(await source.book.book())) ((await source.keptOff(scope)) ? keptOff : shared).add(scopeKey(scope));
      await source.book.settle({ shared, keptOff });
      return { book: await source.book.book(), shared, keptOff };
    },
    outgoing: foldersTravelling,
    incoming: foldersArriving,
    // Removals are folded into a withdrawal only once the account has been read: a pass that only sends would move
    // this computer's folders on from a copy that has not heard another computer's rename or removal, and lose it.
    kept: (book, _known, context, now, read) => foldersSettled(book, context, now, read),
    sessions: async () => new Set(),
  };
}

export class ArtifactFoldersSync extends BookSync<FolderExchange> {
  constructor(deps: BookSyncDeps & { source: ArtifactFoldersSource }) {
    super(artifactFoldersPart(deps.source), deps);
  }
}
