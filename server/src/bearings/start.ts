// Bearings as the server starts it (one line in start-server.ts): the service on this computer's workspace, its
// side asks, and what a turn's end tells it. With sample or scripted data nothing is asked of a real agent.
import type { Agent } from '../model.ts';
import type { Persistence } from '../persistence/types.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import type { KestrelConnect } from '../connect/link/connect.ts';
import type { SideAsk } from '../agents/side-ask.ts';
import { claudeSideAsk } from '../agents/claude/side-ask.ts';
import { codexSideAsk } from '../agents/codex/side-ask.ts';
import { opencodeSideAsk } from '../agents/opencode/side-ask.ts';
import { opencodeLocks, startGate } from '../agents/opencode/one-at-a-time.ts';
import { opencodeLauncher } from '../agents/opencode/process.ts';
import { BearingsService, timerScheduler } from './service.ts';
import { storedBearingsSettings } from './settings-store.ts';
import { onTurnEnd } from './turn-ends.ts';

export interface StartBearings {
  db: Persistence;
  workspace: Workspace;
  runtime: SessionRuntime;
  connect: Pick<KestrelConnect, 'view' | 'keptOff'>;
  dataDir: string;
  /** Sample or scripted data: no real agent is asked. */
  noAsks: boolean;
}

export function realSideAsks(dataDir: string): Partial<Record<Agent, SideAsk>> {
  return {
    claude: claudeSideAsk(),
    codex: codexSideAsk(),
    opencode: opencodeSideAsk({ launch: opencodeLauncher(startGate(opencodeLocks(dataDir))), env: process.env }),
  };
}

export function startBearings({ db, workspace, runtime, connect, dataDir, noAsks }: StartBearings): BearingsService {
  const now = () => Date.now();
  const service = new BearingsService({
    db,
    settings: storedBearingsSettings(db),
    source: {
      state: () => workspace.state(),
      messages: async (id) => (await workspace.storedDetail(id))?.messages ?? null,
      onChange: (listener) => workspace.onChange(listener),
      available: async () => (await runtime.agentAvailability()).available,
      presets: async () => (await runtime.whoDoesWhat.current()).presets,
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
    sideAsks: noAsks ? {} : realSideAsks(dataDir),
    now,
    scheduler: timerScheduler(now),
    turnEnds: (listener) => onTurnEnd(runtime, listener),
    registry: workspace.background,
  });
  if (!noAsks) void service.resumeHistory().catch(() => console.error('[kestrel] Could not resume Bearings history.'));
  return service;
}
