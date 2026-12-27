// A desk with a followup whose list can be run, for the tests of its plan: a scripted agent, two projects, no network.
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Followup } from '@kestrel/agent-contract/core';
import type { PlanAsk, PlanProposal } from '@kestrel/factories';
import type { Persistence } from '../persistence/types.ts';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { FakeAgents, quiesce, type Turn } from '../test-agent.ts';
import { makeRepo } from '../test-repo.ts';
import { Workspace } from '../workspace.ts';
import { FollowupRuns } from './runs.ts';
import { FollowupsService } from './service.ts';

export interface PlanDesk {
  settings: ReturnType<typeof memoryPersistence>;
  workspace: Workspace;
  fake: FakeAgents;
  runtime: SessionRuntime;
  service: FollowupsService;
  runs: FollowupRuns;
}

export function planDesk(settings = memoryPersistence(), fake = new FakeAgents(), dir = mkdtempSync(join(tmpdir(), 'kestrel-plan-')), reviewer?: FakeAgents): PlanDesk & { restarted(): PlanDesk } {
  const workspace = new Workspace(settings);
  const runtime = new SessionRuntime(workspace, { claude: fake.adapter(), ...(reviewer ? { codex: reviewer.adapter() } : {}) }, dir);
  const service = (runtime.followups = new FollowupsService({ book: workspace.followups, workspace, runtime }));
  const runs = (service.runs = runtime.followupRuns = new FollowupRuns(settings, workspace, runtime, service));
  // As after Kestrel stopped and was opened again: only what was stored is there.
  return { settings, workspace, fake, runtime, service, runs, restarted: () => planDesk(settings, fake, dir, reviewer) };
}

export const settle = (d: PlanDesk): Promise<void> => quiesce(d.workspace, d.fake);

export async function saved(d: PlanDesk, items: readonly (string | { text: string; depth?: number })[], projectId: string | null = null): Promise<string> {
  const { pinned } = await d.service.saveManual(null, { title: 'Release', projectId, items: items.map((i) => ({ ...(typeof i === 'string' ? { text: i } : i), checked: false })) });
  return pinned!;
}

export const rowOf = async (d: PlanDesk, id: string) => (await d.service.view()).rows.find((r) => r.id === id)!;
export const keyOf = (list: Followup, text: string): string => list.items.find((i) => i.text === text)!.key!;
export const ask = (d: PlanDesk, id: string, change: PlanAsk): Promise<unknown> => d.runtime.held.perform('followups.plan', { id, change: { ...change } });
export const repo = (d: PlanDesk, name: string) => d.runtime.registerProject(makeRepo(), name);

/** Runs the list with an agent that proposes `plan`, its items named by their words; answers the reviewing session. */
export async function reviewed(d: PlanDesk, id: string, plan: PlanProposal, asked: { machine?: string } = {}): Promise<string> {
  const list = await rowOf(d, id);
  const key = (text: string) => list.items.find((i) => i.text === text)?.key ?? text;
  const said: PlanProposal = {
    tracks: plan.tracks.map((t) => ({ ...t, steps: t.steps.map((s) => ({ ...s, items: s.items.map(key) })) })),
    ...(plan.waits ? { waits: plan.waits.map((w) => ({ ...w, item: key(w.item), after: key(w.after) })) } : {}),
    ...(plan.dates ? { dates: plan.dates.map((x) => ({ ...x, item: key(x.item) })) } : {}),
  };
  const before = d.fake.script;
  const wasHeld = d.fake.hold;
  let answer: { isError?: boolean; text: string } | null = null;
  d.fake.hold = false;
  d.fake.script = async (turn: Turn) => { answer = await turn.options.tools.followupPlan({ ...said }); };
  const { sessionId } = (await d.runtime.held.perform('followups.run', { id, ...asked })) as { sessionId: string };
  await settle(d);
  d.fake.script = before;
  d.fake.hold = wasHeld;
  if (!answer || (answer as { isError?: boolean }).isError) throw new Error(`The plan was not accepted: ${(answer as { text?: string } | null)?.text}`);
  return sessionId;
}

/** Confirms everything selected. */
export async function confirm(d: PlanDesk, id: string): Promise<void> {
  const { plan } = await rowOf(d, id);
  await ask(d, id, { do: 'start', items: Object.entries(plan!.picks).filter(([, pick]) => pick === 'on').map(([key]) => key) });
  await settle(d);
}

/** A run as Kestrel started one before plans: a session that delegates the items itself. */
export async function runFromBeforePlans(settings: Pick<Persistence, 'putSetting'>, runtime: SessionRuntime, service: FollowupsService, id: string, machine: string | null = null): Promise<string> {
  const sessionId = randomUUID();
  const snapshot = await service.patch({ id }, { runSessionId: sessionId });
  await settings.putSetting('followup.run.session.' + sessionId, JSON.stringify({ id: sessionId, machine, snapshot }));
  await runtime.start({ id: sessionId, agent: 'claude', projectId: null, title: snapshot.title, prompt: 'Run it.' });
  return sessionId;
}
