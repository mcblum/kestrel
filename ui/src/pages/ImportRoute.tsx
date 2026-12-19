// The Import page, wired (docs/designs/import.md, section 4): the run under way from the store's
// `importRuns` slice, and the page's Import, Stop and Move to project carried out by importRuns.ts.
// ImportPage.tsx draws; this only connects it.
import { useCallback } from 'react';
import { fileImportedItems } from '@kestrel/agent-contract/shared/menu';
import type { Project } from '@kestrel/agent-contract/model';
import { importActions, useImportRuns, useImportStarting } from '../importRuns.ts';
import { runningRun, type ImportDestination, type ImportSelection } from '../importPlan.ts';
import { contextMenu } from '../menuState.ts';
import { appStore } from '../store.ts';
import { ImportPage } from './ImportPage.tsx';
import type { ImportTab } from './importRows.ts';

const NO_PROJECTS: readonly Project[] = [];

const startImport = async (selection: ImportSelection, destinations: readonly ImportDestination[]): Promise<boolean> => (await importActions.start(selection, destinations)) !== null;
const stopImport = (runId: string) => void importActions.stop(runId);

/** Move to project on the Imported tab: the same choice of projects as an imported row's menu, under the button. */
function chooseProject(sessionIds: readonly string[], from: HTMLElement): void {
  const projects = (appStore.get().workspace?.projects ?? NO_PROJECTS).filter((p) => !p.away).map((p) => ({ id: p.id, name: p.name }));
  contextMenu.openFrom(from, fileImportedItems(sessionIds, projects), { gap: 4, returnFocus: from });
}

export function ImportRoute({ tab, project }: { tab: ImportTab; project?: string }) {
  const run = runningRun(useImportRuns());
  const starting = useImportStarting();
  const onMove = useCallback(chooseProject, []);
  return <ImportPage tab={tab} initialProject={project} run={run} starting={starting} onImport={startImport} onStop={stopImport} onMove={onMove} />;
}
