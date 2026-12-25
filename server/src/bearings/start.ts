// Bearings as the server starts it (one line in start-server.ts): the service on this computer's workspace, its
// side asks, and what a turn's end tells it. With sample or scripted data nothing is asked of a real agent.
import type { Agent } from '@kestrel/agent-contract/core';
import type { Persistence } from '../persistence/types.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import type { KestrelConnect } from '../connect/link/connect.ts';
import type { SideAsk } from '@kestrel/agent-host/agents/side-ask';
import { claudeSideAsk } from '@kestrel/provider-claude/adapter/side-ask';
import { codexSideAsk } from '@kestrel/provider-codex/adapter/side-ask';
import { opencodeSideAsk } from '@kestrel/provider-opencode/adapter/side-ask';
import { opencodeLocks, startGate } from '@kestrel/provider-opencode/adapter/one-at-a-time';
import { opencodeTemp } from '@kestrel/provider-opencode/adapter/temp';
import { opencodeLauncher } from '@kestrel/provider-opencode/adapter/process';
import { BearingsService, timerScheduler } from './service.ts';
import { storedBearingsSettings } from './settings-store.ts';
import { onTurnEnd } from './turn-ends.ts';
import { isComputerKind } from '@kestrel/agent-contract/connect';
import type { LeadFacts } from '../shared/bearings-lead.ts';

export interface StartBearings {
  db: Persistence;
  workspace: Workspace;
  runtime: SessionRuntime;
  connect: Pick<KestrelConnect, 'view' | 'keptOff'> & Partial<Pick<KestrelConnect, 'deviceIdHere'>>;
  dataDir: string;
  /** Sample or scripted data: no real agent is asked. */
  noAsks: boolean;
  /** A test's own side asks and clock, in place of the real ones. */
  sideAsks?: Partial<Record<Agent, SideAsk>>;
  now?: () => number;
}

export function realSideAsks(dataDir: string): Partial<Record<Agent, SideAsk>> {
  return {
    claude: claudeSideAsk(),
    codex: codexSideAsk(),
    opencode: opencodeSideAsk({ launch: opencodeLauncher(startGate(opencodeLocks(dataDir)), opencodeTemp(dataDir)), env: process.env }),
  };
}

/** Who this computer is in the account and the account's computers, for Bearings' lead (shared/bearings-lead.ts). */
async function leadFacts(workspace: Workspace, connect: StartBearings['connect']): Promise<LeadFacts> {
  const view = connect.view();
  const me = view.enabled && view.account.state === 'signed-in' ? (connect.deviceIdHere?.() ?? null) : null;
  const hereName = view.computerName;
  if (me === null) return { me: null, computers: null, nameOf: () => null, hereName };
  const computers = view.devices.filter((d) => d.inAccount && isComputerKind(d.kind)).map((d) => ({ id: d.id, name: d.name }));
  const [cards, offers] = await Promise.all([workspace.account.machines(), workspace.accountOffers.view()]);
  return {
    me, hereName, computers: computers.length > 0 ? computers : null,
    nameOf: (id) => cards.find((c) => c.id === id)?.name ?? null,
    // By what it published: it needs Claude or OpenCode, as Bearings reads with no other (CODEX_LEFT_OUT).
    cannot: (id) => {
      const published = offers[id]?.offers;
      if (!published) return undefined;
      return published.providers.some((p) => p.agent === 'claude' || p.agent === 'opencode') ? null : 'it has neither Claude nor OpenCode ready.';
    },
  };
}

export function startBearings({ workspace, runtime, connect, dataDir, noAsks, sideAsks, now = () => Date.now() }: StartBearings): BearingsService {
  const service = new BearingsService({
    // Every session's moments: this computer's, and those the lead wrote for the account's other computers.
    db: workspace.bearingsMoments,
    incoming: (listener) => workspace.bearingsMoments.onChange((_id, _record, from) => {
      if (from === 'account') listener();
    }),
    settings: storedBearingsSettings(workspace.bearings),
    book: workspace.bearings,
    source: {
      // The account's sessions: the lead reads every computer's, and every computer shows their moments.
      state: () => workspace.view(),
      messages: async (id) => (await workspace.storedDetail(id))?.messages ?? ((await workspace.account.head(id)) ? await workspace.account.messages(id) : null),
      lead: () => leadFacts(workspace, connect),
      onChange: (listener) => workspace.onChange(listener),
      available: async () => (await runtime.agentAvailability()).available,
      recentlyAvailable: async () => (await runtime.recentAgentAvailability()).available,
      presets: async () => (await runtime.whoDoesWhat.current()).presets,
      modelToSend: (agent, id) => runtime.modelToSend(agent, id),
      planUsage: () => runtime.planUsage.view(),
      // With no account nothing is kept off.
      keptOff: () => {
        const view = connect.view();
        return view.enabled && view.account.state === 'signed-in' ? connect.keptOff() : [];
      },
      projectName: async (project) => {
        const keys = await workspace.repos.ofProject(project);
        return keys[0] ? `account|${keys[0]}` : null;
      },
    },
    sideAsks: sideAsks ?? (noAsks ? {} : realSideAsks(dataDir)),
    now,
    scheduler: timerScheduler(now),
    // This computer's turns as they end, and another computer's as its head says it finished one.
    turnEnds: (listener) => {
      const here = onTurnEnd(runtime, listener);
      const there = workspace.account.onHeads((heads) => {
        for (const head of heads) if (head.state !== 'running') listener(head.id);
      });
      return () => {
        here();
        there();
      };
    },
    registry: workspace.background,
  });
  if (!noAsks) void service.resumeHistory().then(() => service.startRecaps()).catch(() => console.error('[kestrel] Could not resume Bearings history.'));
  return service;
}
