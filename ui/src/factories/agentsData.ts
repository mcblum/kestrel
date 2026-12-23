// The agents' book as the Factories pages read and change it (server agent-book/). The book itself is held once, in the
// store's `agents` slice, pushed whole by the server; the pages read it through these selectors and change it only
// through the book's routes, after which the push brings the new view. The projects an agent may be scoped to are a
// route of their own, held once through useResource.
import type { AgentsView } from '@kestrel/factories';
import type { AccountAgent, AgentDraft, AgentLesson, LearningMode, NotifyChannel } from '@kestrel/agent-contract/factories';
import type { AgentScope } from '@kestrel/factories';
import type { RoleDef } from '@kestrel/agent-contract/core';
import type { Scorecard } from '@kestrel/factories';
import type { AgentNotesRow } from '@kestrel/agent-contract/sessions';
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import { useResource } from '../data/resources.ts';
import { act, call, useApp } from '../store.ts';

const NO_AGENTS: readonly AccountAgent[] = [];
const NO_ROLES: readonly RoleDef[] = [];
const NO_SCOPES: readonly AgentScope[] = [];
const NO_NOTES: readonly AgentNotesRow[] = [];

/** The book, or null until the first push. */
export const useAgentsView = (): AgentsView | null => useApp((s) => s.agents);
export const useAgents = (): readonly AccountAgent[] => useApp((s) => s.agents?.agents ?? NO_AGENTS);
export const useRoles = (): readonly RoleDef[] => useApp((s) => s.agents?.roles ?? NO_ROLES);
export const useAgent = (id: string): AccountAgent | undefined => useApp((s) => s.agents?.agents.find((a) => a.id === id));
/** An agent's scorecard (shared/agent-parts.ts `scorecardOf`, worked out by the server once per change). */
export const useScorecard = (id: string): Scorecard | undefined => useApp((s) => s.agents?.scorecards?.[id]);
/** Which projects an agent serves have its notes file (shared/agent-notes.ts), as the server worked it out once per change. */
export const useAgentNotes = (id: string): readonly AgentNotesRow[] => useApp((s) => s.agents?.notes?.[id] ?? NO_NOTES);

/** The account's channels a notify stage names; undefined until the first push. */
export const useNotifyChannels = (): readonly NotifyChannel[] | undefined => useApp((s) => s.agents?.channels);

const SCOPES_PATH = '/api/agent-book/scopes';
const asScopes = (raw: unknown): Sourced<AgentScope[]> => ready(Array.isArray((raw as { projects?: unknown })?.projects) ? (raw as { projects: AgentScope[] }).projects : []);

/** Every project an agent may be scoped to, asked again when the projects change. */
export function useScopes(): readonly AgentScope[] {
  const projectsKey = useApp((s) => s.workspace?.projects.map((p) => p.id).join(',') ?? '');
  const held = useResource(SCOPES_PATH, asScopes, projectsKey).value;
  return held.state === 'ready' ? held.value : NO_SCOPES;
}

const agentPath = (id: string) => `/api/agent-book/${encodeURIComponent(id)}`;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

/** A new agent; its id, or undefined when it was refused (the reason is shown as the app's error). */
export const createAgent = (def: AgentDraft, text = '', newRole?: { name: string; kind: string; about: string }): Promise<{ id: string } | undefined> => act(() => call<{ id: string }>('/api/agent-book', json('POST', { def, text, newRole })));
export const changeDefinition = (id: string, def: AgentDraft): Promise<AccountAgent | undefined> => act(() => call<AccountAgent>(agentPath(id), json('PATCH', { def })));
export const changeInstructions = (id: string, text: string): Promise<AccountAgent | undefined> => act(() => call<AccountAgent>(`${agentPath(id)}/instructions`, json('PUT', { text })));
export const restoreVersion = (id: string, version: number): Promise<AccountAgent | undefined> => act(() => call<AccountAgent>(`${agentPath(id)}/restore`, json('POST', { version })));
export const deleteAgent = (id: string): Promise<{ deleted: string } | undefined> => act(() => call<{ deleted: string }>(agentPath(id), { method: 'DELETE' }));
export const addRole = (role: { name: string; kind: string; about: string }): Promise<RoleDef | undefined> => act(() => call<RoleDef>('/api/agent-roles', json('POST', role)));
export const removeRole = (id: string): Promise<{ removed: string } | undefined> => act(() => call<{ removed: string }>(`/api/agent-roles/${encodeURIComponent(id)}`, { method: 'DELETE' }));

/** The account's learning mode (Settings → Factories); Ask first until the first push says otherwise. */
export const useLearning = (): LearningMode => useApp((s) => s.agents?.learning ?? 'ask');
/** "Try it before it is called done" (Settings → Factories → Checks): off until switched on. */
export const useTryFirst = (): boolean => useApp((s) => s.agents?.tryFirst ?? false);
export const setTryFirst = (on: boolean): Promise<{ tryFirst: boolean } | undefined> => act(() => call<{ tryFirst: boolean }>('/api/agent-book/try-first', json('PUT', { on })));
export const setLearning = (mode: LearningMode): Promise<{ learning: LearningMode } | undefined> => act(() => call<{ learning: LearningMode }>('/api/agent-book/learning', json('PUT', { mode })));
/** An agent's own mode; null follows the account's. */
export const setAgentLearning = (id: string, mode: LearningMode | null): Promise<AccountAgent | undefined> => act(() => call<AccountAgent>(`${agentPath(id)}/learning`, json('PUT', { mode })));
export const changeLesson = (id: string, key: string, change: { keep?: true; seen?: true; text?: string }): Promise<AccountAgent | undefined> =>
  act(() => call<AccountAgent>(`${agentPath(id)}/lessons/${encodeURIComponent(key)}`, json('PATCH', change)));
export const removeLessons = (id: string, keys: readonly string[]): Promise<{ removed: AgentLesson[] } | undefined> => act(() => call<{ removed: AgentLesson[] }>(`${agentPath(id)}/lessons/remove`, json('POST', { keys })));
export const restoreLessons = (id: string, lessons: readonly AgentLesson[]): Promise<AccountAgent | undefined> => act(() => call<AccountAgent>(`${agentPath(id)}/lessons/restore`, json('POST', { lessons })));
