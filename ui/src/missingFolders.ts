// The folders of this computer's projects that are not on disk (GitHub issue 1), asked of the server
// (`GET /api/projects/missing-folders`) and held once in the store by route. Asked again when the
// projects' folders change and whenever the window gains focus, since a folder moved in Finder makes no
// change Kestrel hears of. A project only another computer has is never counted (shared/folder-moves.ts).
import { useState } from 'react';
import type { MissingFolder } from '@kestrel/server/folder-moves';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useAskAgain } from './components/details/sources.ts';
import { useResource } from './data/resources.ts';
import { useApp } from './store.ts';

const PATH = '/api/projects/missing-folders';
const NONE: readonly MissingFolder[] = [];

const isMissing = (v: unknown): v is MissingFolder =>
  typeof v === 'object' && v !== null && typeof (v as MissingFolder).folderId === 'string' && typeof (v as MissingFolder).projectId === 'string';

function parse(raw: unknown): Sourced<readonly MissingFolder[]> {
  const folders = (raw as { folders?: unknown })?.folders;
  return ready(Array.isArray(folders) ? folders.filter(isMissing) : []);
}

/** The missing folders, empty until the server has answered (or when it could not). */
export function useMissingFolders(): readonly MissingFolder[] {
  const [tick, setTick] = useState(0);
  useAskAgain(null, setTick);
  const folders = useApp((s) => s.workspace?.projects.map((p) => p.folders.map((f) => f.path).join('\n')).join('\n\n') ?? '');
  const { value } = useResource(PATH, parse, `${folders}#${tick}`);
  return value.state === 'ready' ? value.value : NONE;
}
