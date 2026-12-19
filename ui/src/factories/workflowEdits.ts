import { END, type Workflow, type WorkflowStage } from '@kestrel/agent-contract/shared/workflow';

/** Insert on exactly one way. The new stage continues to that way's original destination. */
export function insertStage(def: Workflow, after: string, edge: number, id: string, stage: WorkflowStage): Workflow {
  const source = def.stages[after];
  const way = source?.to[edge];
  const inserted = { ...stage, to: [{ stage: way?.stage ?? END, when: 'Continue' }] };
  if (!source) return { ...def, start: id, stages: { ...def.stages, [id]: inserted } };
  const rewired = { ...source, to: way ? source.to.map((current, i) => i === edge ? { ...current, stage: id } : current) : [{ stage: id, when: 'Continue' }] };
  const stages = Object.fromEntries(Object.entries(def.stages).flatMap(([key, value]) => key === after
    ? [[key, rewired], [id, inserted]]
    : [[key, value]]));
  return { ...def, stages };
}

export function inboundWays(def: Workflow, id: string): string[] {
  return Object.entries(def.stages).filter(([key, stage]) => key !== id && stage.to.some(way => way.stage === id)).map(([, stage]) => stage.name);
}

/** Keep the inbound ways so the editor can show the parser's repair location. */
export function removeStage(def: Workflow, id: string): Workflow {
  const stages = { ...def.stages };
  delete stages[id];
  return { ...def, stages };
}
