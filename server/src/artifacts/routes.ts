// The routes the pages read for artifacts and workflows (docs/designs/kestrel-artifacts.md, sections 7, 8 and 10): the
// scripts a workflow's next run will use, what a run kept and what its stages made, a session's outputs with those of the
// sessions under it, Changes between two versions, and the user's choice of the version in use ("Use version N").
import { Refused } from '@kestrel/agent-contract/core';
import { instructionsDiff, PROPOSAL_DIFF_MAX } from '../agent-book/propose.ts';
import { artifactKind, artifactName, isTextKind, keptVersions, versionNumber } from '@kestrel/agent-contract/artifacts';
import { subtreeIds } from '@kestrel/agent-contract/core';
import type { Link } from '@kestrel/agent-contract/core';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { Workflow } from '@kestrel/agent-contract/workflows';
import type { ArtifactStore } from './store.ts';
import type { WorkflowArtifacts } from './workflow-artifacts.ts';
import type { ArtifactChanges } from '@kestrel/artifacts';

type Answer = { status: number; body: unknown };

export interface ArtifactRoutesDeps {
  store: ArtifactStore;
  workflowArtifacts: WorkflowArtifacts;
  workflow(id: string): Promise<{ factory: string; def: Workflow } | null>;
  run(id: string): Promise<Run | null>;
  links(): Promise<readonly Link[]>;
  factoriesOn(): boolean;
}

/** Behind the Factories switch: a workflow's scripts and a run's artifacts. */
export async function workflowArtifactsRoute(parts: readonly string[], method: string, deps: ArtifactRoutesDeps): Promise<Answer | null> {
  if (method !== 'GET' || parts.length !== 4 || parts[3] !== 'artifacts') return null;
  if (parts[1] === 'workflows') {
    const workflow = await deps.workflow(parts[2]!);
    if (!workflow) return { status: 404, body: { error: 'There is no such workflow.' } };
    return { status: 200, body: { scripts: await deps.workflowArtifacts.scripts(workflow.factory, workflow.def) } };
  }
  if (parts[1] === 'runs') {
    const run = await deps.run(parts[2]!);
    if (!run) return { status: 404, body: { error: 'There is no such run.' } };
    return { status: 200, body: await deps.workflowArtifacts.ofRun(run) };
  }
  return null;
}

/** Not behind the switch: a session's outputs, Changes, and the user's choice of the version in use. */
export async function artifactRoutes(parts: readonly string[], method: string, url: URL, read: () => Promise<Record<string, unknown>>, deps: ArtifactRoutesDeps): Promise<Answer | null> {
  // GET /api/sessions/:id/outputs — what it and the sessions under it saved.
  if (method === 'GET' && parts[1] === 'sessions' && parts.length === 4 && parts[3] === 'outputs') {
    const ids = new Set(subtreeIds(parts[2]!, [...(await deps.links())]));
    ids.add(parts[2]!);
    return { status: 200, body: { outputs: await deps.workflowArtifacts.ofSessions(ids) } };
  }
  // Every other artifact route is the library's (library.ts), its folders' among them.
  if (parts[1] !== 'artifacts' || parts.length !== 4 || (parts[3] !== 'current' && parts[3] !== 'changes')) return null;
  const record = await deps.store.get(decodeURIComponent(parts[2]!));
  if (!record) return { status: 404, body: { error: 'That artifact is not on this computer.' } };
  // POST /api/artifacts/:id/current { version } — the user's word: that version is the one in use, at once.
  if (method === 'POST' && parts.length === 4 && parts[3] === 'current') {
    const body = await read();
    const version = typeof body.version === 'string' ? body.version : '';
    await deps.store.setFields(record.id, { current: version }, (now) => {
      if (!keptVersions(now).some((v) => v.id === version)) throw new Refused(`That version of ${artifactName(now)} is no longer kept.`);
    });
    return { status: 200, body: { ok: true } };
  }
  // GET /api/artifacts/:id/changes?from=<version>&to=<version> — what changed, never written to a log.
  if (method === 'GET' && parts.length === 4 && parts[3] === 'changes') {
    const kept = keptVersions(record);
    const from = kept.find((v) => v.id === url.searchParams.get('from'));
    const to = kept.find((v) => v.id === url.searchParams.get('to'));
    if (!from || !to) return { status: 404, body: { error: 'That version is no longer kept.' } };
    const name = artifactName(record);
    const answer: ArtifactChanges = { from: versionNumber(record, from.id), to: versionNumber(record, to.id) };
    const bytes = { from: { size: from.size, sha256: from.sha256 }, to: { size: to.size, sha256: to.sha256 } };
    if (!isTextKind(artifactKind(name, from.mediaType)) || !isTextKind(artifactKind(name, to.mediaType)) || from.size + to.size > 4 * PROPOSAL_DIFF_MAX) return { status: 200, body: { ...answer, bytes } };
    try {
      const [a, b] = await Promise.all([deps.store.read(record, from), deps.store.read(record, to)]);
      const diff = await instructionsDiff(a.toString('utf8'), b.toString('utf8'), answer.from, answer.to);
      return { status: 200, body: diff ? { ...answer, diff } : { ...answer, bytes } };
    } catch (error) {
      if (error instanceof Refused) return { status: 404, body: { error: error.message } };
      throw error;
    }
  }
  return null;
}
