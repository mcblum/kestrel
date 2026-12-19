// Importing sessions, outside React (docs/designs/import.md, sections 4, 5a and 9a). The runs are the
// store's `importRuns` slice (this module owns the writes), filled from the server's `import-runs` push;
// the found list is the route's resource (`IMPORT_FOUND_PATH`), asked again when an import ends or is
// undone. Each action says what it did in a toast, with Undo; Undo calls the same route the other way and
// is not itself announced. The order an import is carried out in is importPlan.ts's.
import type { ClaudeExportAnswer, ClaudeSelection } from '@kestrel/agent-contract/shared/claude-ai-export';
import type { ConnectView } from '@kestrel/agent-contract/shared/connect';
import type { FoundAnswer, ImportRun, SessionRef } from '@kestrel/server/import-runs';
import { ready, unavailable, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { connectActions } from './connectStore.ts';
import { fetchResource } from './data/resources.ts';
import { broughtIn, carryOutImport, endedRuns, fileRequest, importedText, importRequest, keepRuns, movedText, sendParted, startAnswered, startImportOnce, undoneText, type ImportDestination, type ImportSelection } from './importPlan.ts';
import { act, actions, appStore, call, importSocket, setApp, useApp } from './store.ts';
import { toasts } from './toasts.ts';

export const IMPORT_FOUND_PATH = '/api/import/found';
const IMPORT_PATH = '/api/import';

export function asFoundAnswer(raw: unknown): Sourced<FoundAnswer> {
  const answer = raw as Partial<FoundAnswer> | null;
  return Array.isArray(answer?.sessions) && Array.isArray(answer.refused)
    ? ready({ sessions: answer.sessions, refused: answer.refused })
    : unavailable('Kestrel could not list sessions on this computer.');
}

/** The route that lists what the picked zips of a claude.ai export hold, read in place by the server. Asked by route, not kept. */
export const claudeExportPath = (paths: readonly string[]): string | null =>
  paths.length === 0 ? null : `${IMPORT_PATH}/claude-ai?${paths.map((p) => `path=${encodeURIComponent(p)}`).join('&')}`;

export function asClaudeExport(raw: unknown): Sourced<ClaudeExportAnswer> {
  const answer = raw as Partial<ClaudeExportAnswer> | null;
  return Array.isArray(answer?.chats) && Array.isArray(answer.projects) && Array.isArray(answer.refused) && Array.isArray(answer.files)
    ? ready({ files: answer.files, chats: answer.chats, projects: answer.projects, refused: answer.refused })
    : unavailable('Kestrel could not read the export.');
}

/** Picks the export's zips, or their folder: the shell's chooser, or [] where there is none (a plain browser) or it was cancelled. */
export const pickExport = async (): Promise<string[]> => (await window.kestrelShell?.pickExport?.()) ?? [];

/** The runs this window started: only it says what each did. */
const startedHere = new Set<string>();

/** The found list, and every export listing held, asked again: what is imported now shows as imported. */
const refreshFound = () => {
  void fetchResource(IMPORT_FOUND_PATH, asFoundAnswer);
  for (const path of appStore.get().resources.keys()) if (path.startsWith(`${IMPORT_PATH}/claude-ai?`)) void fetchResource(path, asClaudeExport);
};

function put(raw: unknown): void {
  if (!Array.isArray(raw)) return;
  const prev = appStore.get().importRuns;
  const next = keepRuns(prev, raw as ImportRun[]);
  if (next === prev) return;
  setApp({ importRuns: next });
  const ended = endedRuns(prev, next);
  ended.forEach(announce);
  if (ended.length > 0) refreshFound();
}

/** An import this window started has ended: say what it did, with Undo when it brought any in. Once. */
function announce(run: ImportRun): void {
  if (!startedHere.delete(run.id)) return;
  toasts.show(importedText(run), broughtIn(run) ? () => void importActions.undo(run.id) : undefined);
}

importSocket.register({
  message: (message) => {
    if (message.type === 'import-runs') put(message.runs);
  },
  // The push on connect comes only when there are runs, and may have come before this module was loaded: ask once.
  opened: () => void call<{ runs: ImportRun[] }>(`${IMPORT_PATH}/runs`).then((answer) => put(answer.runs), () => undefined),
});

/** Every import the server keeps, newest first. */
export const useImportRuns = (): readonly ImportRun[] => useApp((s) => s.importRuns);

/** An import is being started from this window: Import and "Add project and import" wait. */
export const useImportStarting = (): boolean => useApp((s) => s.importStarting);

/** The one hold on starting an import, in the store. */
const startHold = { starting: () => appStore.get().importStarting, set: (on: boolean) => setApp({ importStarting: on }) };

const post = <T>(path: string, body: unknown = {}) => call<T>(path, { method: 'POST', body: JSON.stringify(body) });

/** Kestrel Connect is on and someone is signed in: an import asks first what stays off it. */
export const asksWhatStaysOff = (connect: ConnectView | null): connect is ConnectView => connect?.enabled === true && connect.account.state === 'signed-in';

export const importActions = {
  /**
   * Imports the selection: a repository's project first, then the Kestrel Connect step's choices,
   * saved, then the import itself (`carryOutImport`). Its count is pushed; the toast comes when it ends.
   * Held as being started from the click until it is accepted or refused (`startImportOnce`): a second
   * click meanwhile does nothing. Null when nothing was started (a step was refused, and said so).
   */
  start: async (selection: ImportSelection, destinations: readonly ImportDestination[]): Promise<ImportRun | null> => {
    const connect = appStore.get().connect;
    const accountId = connect?.accounts?.find((account) => account.active)?.id ?? null;
    const run = await startImportOnce(startHold, () => carryOutImport({
      addProject: async (path) => (await actions.registerProject(path))?.id ?? null,
      keptOff: () => asksWhatStaysOff(connect) ? connect.held.keptOff : null,
      saveKeptOff: (keptOff) => connectActions.setHeld({ keptOff }, accountId),
      saveProjectSharing: (projectSharing) => connectActions.setHeld({ projectSharing }, accountId),
      // Only what names each session goes; a long selection in parts that join one import.
      start: async (sessions: SessionRef[], claude?: ClaudeSelection) => (await act(() => sendParted<ImportRun>(post, IMPORT_PATH, importRequest(sessions, claude)))) ?? null,
    }, selection, destinations));
    if (!run) return null;
    startedHere.add(run.id);
    // The pushes may have come before this answer: never put back an older count, and one that already ended is said now.
    const { add, ended } = startAnswered(appStore.get().importRuns.find((r) => r.id === run.id), run);
    if (add) put([run, ...appStore.get().importRuns]);
    if (ended) {
      announce(ended);
      refreshFound();
    }
    return run;
  },
  /** Stops after the session being brought in now; the ones in stay, and the toast says so. */
  stop: (id: string) => act(() => post<ImportRun>(`${IMPORT_PATH}/runs/${encodeURIComponent(id)}/stop`)),
  /** The import toast's Undo: removes exactly what it brought in. Said only when some had been carried on and were kept. */
  undo: async (id: string) => {
    const answer = await act(() => post<{ removed: number; kept: number; instructionsKept?: string[] }>(`${IMPORT_PATH}/runs/${encodeURIComponent(id)}/undo`));
    if (!answer) return;
    const kept = undoneText(answer);
    if (kept) toasts.show(kept);
    refreshFound();
  },
  /** Files imported sessions in a project, or in none (null): out of IMPORTED, in one filing however many. Announced with Undo. */
  file: async (sessionIds: readonly string[], projectId: string | null) => {
    if (sessionIds.length === 0) return;
    const answer = await act(() => sendParted<{ filing: string; count: number }>(post, `${IMPORT_PATH}/file`, fileRequest(sessionIds, projectId)));
    if (!answer) return;
    const name = projectId === null ? null : (appStore.get().workspace?.projects.find((p) => p.id === projectId)?.name ?? 'the project');
    toasts.show(movedText(sessionIds.length, name), () => void importActions.unfile(answer.filing));
  },
  /** The Undo of a filing: the server kept what it changed, under the id the filing answered. */
  unfile: (filing: string) => act(() => post<void>(`${IMPORT_PATH}/unfile`, { filing })),
};
