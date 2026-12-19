// What a run is called in the window (floorModel.ts `runTitle`), with the PR store's requests from the one store.
import { useCallback } from 'react';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { useApp } from '../store.ts';
import { runProject, runTitle } from './floorModel.ts';

/** `runTitle` with the PR store's requests, so a pull request workflow's run is named by its request. */
export function useRunTitle(): (run: Run) => string {
  const requests = useApp((s) => s.pullRequests);
  return useCallback((run: Run) => runTitle(run, requests), [requests]);
}

export function useRunProject(run: Run | undefined) {
  return useApp(s => runProject(s.workspace?.projects, run));
}

export function projectLabel(run: Run | undefined, project: { name: string } | undefined) {
  return project?.name ?? (run?.project ? 'Unknown project' : 'No project');
}
