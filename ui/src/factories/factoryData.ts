// The factories' book as the factory level's pages read and change it (server factories/). The view is held once, in
// the store's `factories` slice, pushed whole by the server; one factory whole, its inputs and older arrivals are
// routes held once through useResource. Every change goes through the book's routes, after which the push brings the
// new view; nothing here keeps a copy of its own.
import { useCallback, useMemo, useState } from 'react';
import type { FactorySummary, FactoryWhole } from '@kestrel/server/factories';
import type { ArrivalSummary } from '@kestrel/server/arrivals';
import { mayHaveOlder } from './floorModel.ts';
import type { AgentScope } from '@kestrel/server/agent-book-routes';
import { scopeName } from '@kestrel/server/agent-book-routes';
import { ready, type Sourced } from '@kestrel/server/sourced';
import { fetchResource, useResource } from '../data/resources.ts';
import { act, call, useApp } from '../store.ts';

const NO_FACTORIES: readonly FactorySummary[] = [];
const NO_ARRIVALS: readonly ArrivalSummary[] = [];

/** The account's factories, newest first, then The Nest. */
export const useFactories = (): readonly FactorySummary[] => useApp((s) => s.factories?.factories ?? NO_FACTORIES);
export const useFactory = (id: string): FactorySummary | undefined => useApp((s) => s.factories?.factories.find((f) => f.id === id));
/** What arrived, the newest of each factory as pushed. */
export const usePushedArrivals = (): readonly ArrivalSummary[] => useApp((s) => s.factories?.arrivals ?? NO_ARRIVALS);

const factoryPath = (id: string) => `/api/factories/${encodeURIComponent(id)}`;
const asWhole = (raw: unknown): Sourced<FactoryWhole> => ready(raw as FactoryWhole);

/** One factory whole (its projects with who does each role, agents, workflows), asked again whenever its summary changes. */
export function useFactoryWhole(id: string): FactoryWhole | null {
  const summary = useFactory(id);
  const agentsAt = useApp((s) => s.agents?.agents.length ?? 0);
  const key = summary ? `${summary.version}:${summary.at}:${summary.agents}:${summary.workflows}:${summary.projects.join(',')}:${agentsAt}` : '';
  const held = useResource(summary ? factoryPath(id) : null, asWhole, key, undefined, true).value;
  return held.state === 'ready' ? held.value : null;
}

/** Older arrivals of a factory, a page at a time (`GET …/arrivals/:before`), held once per page in the store. */
export function useOlderArrivals(id: string, pushed: readonly ArrivalSummary[]): { older: ArrivalSummary[]; more: boolean; loading: boolean; loadMore: () => void } {
  const [pages, setPages] = useState<number[]>([]);
  const resources = useApp((s) => s.resources);
  const held = useMemo(() => pages.map((before) => resources.get(`${factoryPath(id)}/arrivals/${before}`) as Sourced<{ arrivals: ArrivalSummary[]; more: boolean }> | undefined), [resources, pages, id]);
  const older = useMemo(() => held.flatMap((p) => (p?.state === 'ready' ? p.value.arrivals : [])), [held]);
  const last = held.at(-1);
  const loading = pages.length > 0 && (!last || last.state === 'loading');
  const mine = pushed.filter((a) => a.factory === id);
  const oldestPushed = mine.reduce((min, a) => Math.min(min, a.at), Infinity);
  const more = pages.length === 0 ? mayHaveOlder(mine.length) : last?.state === 'ready' ? last.value.more : false;
  const loadMore = useCallback(() => {
    const before = older.length ? Math.min(...older.map((a) => a.at)) : oldestPushed;
    if (!Number.isFinite(before) || pages.includes(before)) return;
    const path = `${factoryPath(id)}/arrivals/${before}`;
    setPages((p) => [...p, before]);
    void fetchResource(path, (raw) => ready(raw as { arrivals: ArrivalSummary[]; more: boolean }));
  }, [id, older, oldestPushed, pages]);
  return { older, more, loading, loadMore };
}

/** A project's name by its repository key: the project on this computer with that repository, else the key. */
export const projectNameOf = (key: string, scopes: readonly AgentScope[]): string => scopeName(key, scopes);
export const projectIdOf = (key: string, scopes: readonly AgentScope[]): string | null => scopes.find((p) => p.keys.includes(key))?.projectId ?? null;

/** The foreman's session of a factory on this computer: its newest. */
export const useForemanSession = (factory: string): string | null => useApp((s) => {
  let best: { id: string; at: number } | null = null;
  for (const session of s.workspace?.sessions ?? []) {
    if (session.purpose !== 'foreman' || session.foremanOf !== factory) continue;
    const at = session.lastActivityAt ?? 0;
    if (!best || at > best.at) best = { id: session.id, at };
  }
  return best?.id ?? null;
});

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const answerOf = <T>(path: string, init: RequestInit): Promise<T | undefined> => act(() => call<T>(path, init));

export const createFactory = (draft: { name: string; purpose: string; projects: readonly string[] }) => answerOf<{ id: string }>('/api/factories', json('POST', draft));
export const changeFactory = (id: string, change: Partial<Pick<FactorySummary, 'name' | 'purpose' | 'projects' | 'context' | 'foreman' | 'settings'>>) => answerOf<FactorySummary>(factoryPath(id), json('PATCH', change));
/** A request typed to the factory: its foreman routes it or asks the user. */
export const sendRequest = (id: string, text: string) => answerOf<ArrivalSummary>(`${factoryPath(id)}/requests`, json('POST', { text }));
/** A workflow started by hand in a project of the factory. */
export const startByHand = (id: string, start: { project: string; workflow: string; text: string; options?: Record<string, unknown> }) => answerOf<ArrivalSummary>(`${factoryPath(id)}/start`, json('POST', start));
export type ForemanAnswer = { project: string; workflow: string } | { text: string } | { decline: true };
export const answerArrival = (id: string, arrival: string, answer: ForemanAnswer) => answerOf<ArrivalSummary>(`${factoryPath(id)}/arrivals/${encodeURIComponent(arrival)}/answer`, json('POST', answer));
export const moveRun = (id: string, run: string, to: { project: string; workflow: string }) => answerOf<{ id: string }>(`${factoryPath(id)}/runs/${encodeURIComponent(run)}/move`, json('POST', to));
export const pauseRun = (run: string) => answerOf<unknown>(`/api/runs/${encodeURIComponent(run)}/pause`, { method: 'POST' });
