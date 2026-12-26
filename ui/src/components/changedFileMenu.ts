// The right-click menu on a file in a session's Changes panel. The items come from
// @kestrel/agent-contract/core; opening and showing in Finder go through the server (file-open-api.ts),
// which runs on the same Mac, so they work in the app and in a plain browser. For a session another computer
// runs, the server brings a read-only copy here first (sessions/open-elsewhere.ts).
import type { ChangedFile } from '@kestrel/agent-contract/core';
import { absolutePath, changedFileMenu, filePick, type FileOpeners } from '@kestrel/agent-contract/core';
import { runMenuAction } from '../commands.ts';
import { contextMenu } from '../menuState.ts';
import { ready } from '@kestrel/agent-contract/core';
import { fetchResource } from '../data/resources.ts';
import { actions, appStore, runsElsewhere } from '../store.ts';

/** Where the menu's paths come from: the session and its working folder. */
export interface FileMenuSource {
  sessionId: string;
  folder: string | null;
}

const NONE: FileOpeners = { editors: [], reveal: false };
const EDITORS = '/api/editors';
const asOpeners = (raw: unknown) => ready(raw as FileOpeners);

/** The server's editors, held in the app store and asked for once; none (copies only) when it cannot say, and then asked again next time. */
export async function loadOpeners(): Promise<FileOpeners> {
  const held = () => appStore.get().resources.get(EDITORS);
  if (held()?.state !== 'ready') await fetchResource(EDITORS, asOpeners);
  const answer = held();
  return answer?.state === 'ready' ? (answer.value as FileOpeners) : NONE;
}

/** Shows a file, or the folder of a deleted one. Another computer's folder has no copy to show: its path is copied instead. */
function reveal(source: FileMenuSource, path: string, isFolder: boolean): Promise<void> {
  const elsewhere = runsElsewhere(source.sessionId) !== undefined;
  if (elsewhere && isFolder) return actions.reveal(source.folder ? absolutePath(source.folder, path) : path, source.sessionId);
  return actions.openInApp(source.sessionId, 'reveal-file', { path });
}

/** Opens the menu at the right-click. `select` shows the file's diff, as a left click on the row does. */
export async function openChangedFileMenu(x: number, y: number, file: ChangedFile, shown: boolean, source: FileMenuSource, select: () => void, row: HTMLElement): Promise<void> {
  const items = changedFileMenu(file, { ...(await loadOpeners()), folder: source.folder, shown });
  contextMenu.open(x, y, items, {
    returnFocus: row,
    onPick: (item) => {
      const pick = filePick(item, file);
      if (!pick) return void (item.action && runMenuAction(item.action));
      if (pick.kind === 'show-diff') return select();
      if (pick.kind === 'open') return void actions.openInApp(source.sessionId, 'open-file', { path: file.path, editor: pick.editorId });
      void reveal(source, pick.path, file.status === 'D');
    },
  });
}
