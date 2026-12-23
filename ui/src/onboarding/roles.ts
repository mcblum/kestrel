import { AGENT_LABEL, isSelectableAgent, type Agent } from '@kestrel/agent-contract/core';
import { MAX_PRESET_NAME, ROLE_ROWS, whoDoesWhatProblem, withRowList, type RoleRow, type WhoDoesWhat } from '@kestrel/agent-contract';

export type RolePlan = Record<RoleRow, [Agent, string][]>;
export type Catalog = Partial<Record<Agent, string[]>>;

export function readPlan(raw: string): RolePlan | null {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  const plan = {} as RolePlan;
  for (const row of ROLE_ROWS) {
    const choices = parsed?.[row];
    if (!choices || typeof choices !== 'object' || Array.isArray(choices)) return null;
    plan[row] = [];
    for (const [agent, model] of Object.entries(choices)) {
      if (!isSelectableAgent(agent) || typeof model !== 'string' || model.length > 200 || model.trim() !== model) return null;
      plan[row].push([agent, model]);
    }
    if (!plan[row].length) return null;
  }
  return plan;
}

export function applyPlan(stored: WhoDoesWhat, plan: RolePlan, catalog: Catalog): WhoDoesWhat {
  const presets = [...stored.presets];
  let next = { ...stored, presets };
  for (const role of ROLE_ROWS) {
    const row = plan[role];
    if (row.length !== Object.keys(catalog).length || row.some(([agent, model]) => !catalog[agent]?.includes(model))) {
      throw new Error('The recommendation doesn’t match your connected providers and models. Ask for a new recommendation.');
    }
    const ids = row.map(([agent, model]) => {
      const existing = presets.find(p => p.agent === agent && p.model === model && !p.effort && !p.fast);
      if (existing) return existing.id;
      const base = (AGENT_LABEL[agent] + ' ' + (model || 'default')).slice(0, MAX_PRESET_NAME).trim();
      let name = base;
      for (let i = 2; presets.some(p => p.name.toLowerCase() === name.toLowerCase()); i++) {
        const suffix = ' ' + i;
        name = base.slice(0, MAX_PRESET_NAME - suffix.length) + suffix;
      }
      const id = crypto.randomUUID();
      presets.push({ id, name, agent, model, effort: '', fast: false });
      return id;
    });
    next = withRowList(next, role, ids);
  }
  const problem = whoDoesWhatProblem(next);
  if (problem) throw new Error(problem);
  return next;
}
