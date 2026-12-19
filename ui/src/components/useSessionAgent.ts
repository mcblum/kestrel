import { destinationRole, sessionAgentOf, sessionAgents, type ShownAgent } from '@kestrel/server/agent-book-routes';
import { defaultFactoryOf } from '@kestrel/agent-contract/shared/account-factories';
import { kindWrites } from '@kestrel/agent-contract/shared/roles';
import { applyPreset } from '@kestrel/agent-contract/shared/who-does-what';
import { lastModel } from '@kestrel/agent-contract/shared/sticky-controls';
import { tabsView } from '../tabsStore.ts';
import type { Controls } from '@kestrel/agent-contract/shared/tabs';
import { useAgentsView, useScopes } from '../factories/agentsData.ts';
import type { Session } from '@kestrel/agent-contract/model';
import type { ProjectPickerOptions } from './ComposerControls.tsx';
import { useApp } from '../store.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';

// Resolve saved agents against the same project and factory rules as the composer.
export function useSessionChoices() {
  const book = useAgentsView();
  const homes = useApp(s => s.factories);
  const scopes = useScopes();
  const who = useWhoDoesWhat();
  const choicesFor = (projectId: string | null) => {
    const scope = scopes.find(p => p.projectId === projectId);
    const factory = scope && book?.factories && homes ? defaultFactoryOf(scope.keys, homes.factories, homes.defaults) : null;
    return book && scope ? sessionAgents(scope, factory, book.agents, book.roles, who.presets) : [];
  };
  return { book, who, choicesFor };
}

// Overlay the runner on the draft. Changing project or declining the suggestion restores
// the user's original settings, even if the agent and preset use different providers.
export function useSessionAgent(draft: Controls, change: (next: Controls) => void) {
  const { book, who, choicesFor } = useSessionChoices();
  const suggest = who.suggestOrchestrator !== false;
  const eligible = !draft.machine && !draft.teaches && !draft.purpose;
  const choices = eligible ? choicesFor(draft.projectId) : [];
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

// A running session keeps the agent it started with (Session.ranBy): the Preset menu lists its project's
// agents with that one ticked and named on the button; the others are shown and cannot be chosen.
export function useRunningAgent(session: Pick<Session, 'ranBy' | 'startedIn'> | undefined): ProjectPickerOptions | undefined {
  const book = useAgentsView();
  const homes = useApp(s => s.factories);
  const who = useWhoDoesWhat();
  const scope = useScopes().find(p => p.projectId === session?.startedIn);
  if (!session?.ranBy || !book) return undefined;
  const factory = scope && book.factories && homes ? defaultFactoryOf(scope.keys, homes.factories, homes.defaults) : null;
  const offered = scope ? sessionAgents(scope, factory, book.agents, book.roles, who.presets) : [];
  // The agent is the one its record names, wherever it is from: a run's stage may be another factory's agent, and the
  // project's default factory may have changed since. It is listed first when the project no longer offers it.
  const ran = book.agents.find(a => a.id === session.ranBy!.id);
  // Its preset may have been removed since, or its role: it is still the agent that runs the session, named without them.
  const selected: ShownAgent | undefined = offered.find(a => a.id === session.ranBy!.id) ?? (ran && (sessionAgentOf(ran, book.roles, who.presets) ?? { id: ran.id, name: ran.def.name, role: book.roles.find(r => r.id === ran.def.role) }));
  if (!selected) return undefined;
  const choices = offered.some(a => a === selected) ? offered : [selected, ...offered];
  return { selected, choices, fixed: true, missing: false, plainPreset: next => next, choose: () => undefined };
}
