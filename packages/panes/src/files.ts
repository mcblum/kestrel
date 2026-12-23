// What the Files pane shows: one entry of a folder listing and the content of one chosen file. The server reads
// them (server/src/files.ts); the pane renders them.
export interface FileEntry {
  name: string;
  /** Path from the folder's root, with forward slashes. */
  path: string;
  dir: boolean;
}

export type FileContent = { kind: 'text'; text: string; truncated: boolean } | { kind: 'binary' } | { kind: 'too-large'; bytes: number };
