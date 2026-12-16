import { destinationRole, sessionAgents } from '@kestrel/server/agent-book-routes';
import { defaultFactoryOf } from '@kestrel/server/account-factories';
import { kindWrites } from '@kestrel/server/roles';
import { applyPreset } from '@kestrel/server/who-does-what';
import { lastModel } from '@kestrel/server/sticky-controls';
import { tabsView } from '../tabsStore.ts';
import type { Controls } from '@kestrel/server/tabs';
import { useAgentsView, useScopes } from '../factories/agentsData.ts';
import { useApp } from '../store.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';

// Overlay the runner on the draft. Changing project or declining the suggestion restores
// the user's original settings, even if the agent and preset use different providers.
export function useSessionAgent(draft: Controls, change: (next: Controls) => void) {
  const book = useAgentsView();
  const homes = useApp(s => s.factories);
  const who = useWhoDoesWhat();
  const suggest = who.suggestOrchestrator !== false;
  const scope = useScopes().find(p => p.projectId === draft.projectId);
  const factory = scope && book?.factories && homes ? defaultFactoryOf(scope.keys, homes.factories, homes.defaults) : null;
  const eligible = !draft.machine && !draft.teaches && !draft.purpose;
  const choices = eligible && book && scope ? sessionAgents(scope, factory, book.agents, book.roles, who.presets) : [];
  const role = eligible && draft.projectAgent === undefined && book?.roles.find(r => r.id === draft.projectRole);
  const match = role ? destinationRole(role, choices, who) : undefined;
  // Only an assigned role can fall back to a preset. Suggestions require an agent.
  const selected = draft.projectAgent !== undefined ? choices.find(a => a.id === draft.projectAgent)
    : match ? match.selected : suggest ? choices.find(a => a.role.id === 'orchestrator') : undefined;
  const runner = selected?.runner ?? match?.runner;
  const activeRole = selected?.role ?? match?.role;
  const readOnly = !!activeRole && !kindWrites(activeRole.kind);
  const controls = { ...(runner ? { ...applyPreset(draft, runner), smart: false } : draft), ...(readOnly ? { permission: 'readonly' as const } : {}) };
  const choose = (projectAgent: string | null) => change({ ...draft, projectAgent, projectRole: choices.find(c => c.id === projectAgent)?.role.id });
  // A preset changes model controls only. Drop any permission forced by the previous role.
  const plainPreset = (next: Controls) => ({ ...next, permission: draft.permission, projectAgent: null, projectRole: undefined });
  const onChange = (next: Controls) => {
    if (next.projectId !== draft.projectId || next.machine !== draft.machine) {
      const restore = !next.machine && selected?.role.id === 'orchestrator' ? lastModel(tabsView().remembered) : undefined;
      change({ ...draft, ...restore, projectId: next.projectId, machine: next.machine, folderId: next.folderId, groupId: next.groupId, projectAgent: undefined, projectRole: draft.projectAgent ? selected?.role.id ?? draft.projectRole : draft.projectRole });
    } else if (next.projectAgent === null && (next.projectAgent !== draft.projectAgent || next.projectRole !== draft.projectRole)) {
      change(next);
    } else if (next.smart !== controls.smart || next.agent !== controls.agent ||
      next.model !== controls.model || next.effort !== controls.effort || next.fast !== controls.fast) {
      change(plainPreset(next));
    } else {
      change({ ...draft, folderId: next.folderId, permission: readOnly ? draft.permission : next.permission });
    }
  };
  return { controls, readOnly, sessionRole: eligible ? draft.projectRole : undefined, onChange: eligible ? onChange : change, projectAgents: eligible ? { selected, choices, choose, plainPreset, preferredPreset: match?.runner?.id, missing: !!draft.projectAgent && !selected } : undefined };
}
