// The factory runs scene (KESTREL_DEMO=1 KESTREL_DEMO_SCENE=factory-runs; `pnpm demo --factory-runs`): Factories on, one
// factory with one change-request workflow, and its runs at different points, for looking at a run's page (status card,
// stage flow, the stage split below it): one stopped after a retried review, one waiting at its approval gate here, one
// whose review stage waits on its session's permission request, and one running on another computer. Every run passed a
// command stage with long captured output. SAMPLE data: runs are written as they stand; the ones that could move are held
// by another computer or wait for an answer, so nothing here starts an agent on its own.
import { newRun, workflowStep, type Run, type RunEvent } from '@kestrel/agent-contract/shared/workflow-run';
import type { Workflow } from '@kestrel/agent-contract/shared/workflow';
import { withTrySpend, type StageRan } from '@kestrel/agent-contract/shared/stage-ran';
import type { Workspace } from '../workspace.ts';

/** A command's captured output, long enough to scroll inside its own box. */
const VERIFY_OUTPUT = ['$ runner-ops verify --vm 144 --runner 11', 'Guest memory: 16 GiB', 'Runner 11: online', 'Job intake: enabled', 'Checking job history…',
  ...Array.from({ length: 48 }, (_, i) => `  job ${3312 + i}   passed   ${31 + (i % 9)}s   runner-a`), 'All 48 recent jobs passed.', 'Concurrency: 1 (unchanged)'].join('\n');

/** The stage session of the run that waits on its permission request, and the request it shows. */
const ASKING_SESSION = 'sample-stage-review';
const PERMISSION = { id: 'sample-verify-commit', kind: 'approval' as const, tool: 'Bash', title: 'Run a command', detail: 'git verify-commit 7b88cb21d651783d0e832dff81126090481ea0ad',
  options: [{ id: 'allow', label: 'Allow once', role: 'allow' as const }, { id: 'deny', label: 'Deny', role: 'deny' as const }] };

/** What the scene needs of the workspace to hold the stage session that asks. */
export type FactoryRunsSessions = Pick<Workspace, 'addSession' | 'setDetail'>;

/** What the scene needs from the runtime: the switch, a factory, a workflow and where runs are kept. */
export interface FactoryRunsSeedTarget {
  agentBook: { setFactories(on: unknown): Promise<unknown>; switch: { whenRead(): Promise<void> } };
  factories: { create(raw: unknown): Promise<{ id: string }> };
  workflows: { save(id: string | null, raw: unknown, factory?: string): Promise<{ id: string; version: number }>; workflow(id: string): Promise<{ def: Workflow; version: number }> };
}

const MINUTE = 60_000;
const ELSEWHERE = 'sample-worker-node';

const LONG = 'The source revision 7b88cb21d651783d0e832dff81126090481ea0ad matches the remote branch. Production still points to f20eeb40ee48f87241b6fa74bea1ccf3c82b8e5e. I compared all three commits against that base. The only executable change in manifests/nodes/runner-a.pp is the concurrent setting on line 30. The rest of the diff updates two inventory documents and the drain and rollback comments.\n\nThe manifest comparison, whitespace check and all 43 runner tests passed. This worker could not compile a catalog. The preceding review recorded a passing result without the commit ID, so I could not confirm which revision the reviewer saw.\n\nBefore publishing, repeat the review against this exact commit, validate the catalog on a worker that can compile it and confirm a new push would invalidate the approval. Keep runner 11 drained during the next apply. If either job fails to start, restore the previous concurrency setting and verify that intake resumes before closing the change.';

const STAGES = {
  investigate: { name: 'Investigate the requested outcome', does: { role: 'build' }, prompt: 'Investigate.', to: [{ stage: 'plan' }] },
  plan: { name: 'Plan the requested change', does: { role: 'build' }, prompt: 'Plan.', to: [{ stage: 'capacity' }] },
  capacity: { name: 'Check capacity and permissions', does: { role: 'build' }, prompt: 'Check.', to: [{ stage: 'resize' }] },
  resize: { name: 'Drain runner 11 and resize VM 144', does: { role: 'build' }, prompt: 'Resize.', to: [{ stage: 'verify' }] },
  verify: { name: 'Verify guest memory and intake', does: { command: 'runner-ops verify --vm 144 --runner 11' }, to: [{ stage: 'prepare' }] },
  prepare: { name: 'Prepare the configuration change', does: { role: 'build' }, prompt: 'Prepare.', to: [{ stage: 'review' }] },
  review: { name: 'Review the change', does: { role: 'review' }, prompt: 'Review.', retries: 1, to: [{ stage: 'confirm' }] },
  confirm: { name: 'Confirm the reviewed revision is eligible', does: { role: 'review' }, prompt: 'Confirm.', to: [{ stage: 'approve' }] },
  approve: { name: 'Approve publication', does: { gate: true }, prompt: 'Open a merge request for the change to runner 11?', to: [{ stage: 'end', when: 'Approve' }, { stage: 'prepare', when: 'Decline' }] },
};

const HEADLINES: Record<string, string> = {
  investigate: 'Runner 11 identified on VM 144', plan: 'Resize first, then update the configuration',
  capacity: '16 GiB available on the host', resize: 'Memory increased to 16 GiB', verify: 'Runner online and accepting jobs',
  prepare: 'Concurrency raised from 1 to 2', review: 'Rollback instructions verified', confirm: 'Commit and review match',
};

/** What each role's stages ran on (SAMPLE): build on Claude with high effort, review on Codex, which reports no cost. */
const RAN: Record<string, StageRan> = {
  build: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' },
  review: { agent: 'codex', model: 'gpt-6.2-sol' },
};

/** A session's spend so far after `turns` sample turns: tokens for every agent, cost where the agent reports it. */
function spentAfter(ran: StageRan, turns: number) {
  return { costUsd: ran.agent === 'codex' ? 0 : 0.37 * turns, tokens: { input: 48_200 * turns, output: 6_150 * turns } };
}

const REQUEST = 'Resize runner-a and enable two concurrent jobs.\n\nGrow VM 144 to 16 GiB, keep runner 11 drained while it restarts, then raise its concurrency from 1 to 2 in the configuration repository and open a merge request for review.';

type Report = { stage: string; outcome?: 'done' | 'failed' | 'blocked'; headline?: string; summary?: string; to?: string | null }
  /** The stage's session started, and it waits on the user (a permission request of its own). */
  | { stage: string; session: string; asking?: string };

function play(def: Workflow, version: number, workflowId: string, id: string, machine: string, started: number, reports: readonly Report[], title = REQUEST): Run {
  let run = newRun({ id, workflow: { id: workflowId, version, name: def.name }, def, machine, lead: null, project: null, input: { kind: 'you', text: title } } as Parameters<typeof newRun>[0], started);
  let at = started + MINUTE;
  run = workflowStep(run, { type: 'started' } as RunEvent, at).run;
  // Each stage's session spend so far, so a later try's usage counts only its own turns.
  const turns = new Map<string, number>();
  const begin = (stage: string, does: object) => {
    const ran = 'role' in does ? RAN[String(does.role)] : undefined;
    if (!ran) return null;
    run = workflowStep(run, { type: 'ran', stage, ran, usage: turns.has(stage) ? spentAfter(ran, turns.get(stage)!) : null } as RunEvent, at).run;
    return ran;
  };
  for (const r of reports) {
    at += MINUTE + 17_000;
    const stage = STAGES[r.stage as keyof typeof STAGES];
    const ran = begin(r.stage, stage.does);
    if ('session' in r) {
      run = workflowStep(run, { type: 'session', stage: r.stage, session: r.session } as RunEvent, at).run;
      if (r.asking) run = workflowStep(run, { type: 'asking', stage: r.stage, line: r.asking, kind: 'question' } as RunEvent, at + MINUTE).run;
      continue;
    }
    if ('command' in stage.does) {
      run = workflowStep(run, { type: 'exit', stage: r.stage, code: 0, output: VERIFY_OUTPUT, report: HEADLINES[r.stage] } as RunEvent, at).run;
      continue;
    }
    const next = r.to !== undefined ? r.to : 'to' in stage ? stage.to[0]!.stage : null;
    const summary = r.summary ?? `${HEADLINES[r.stage] ?? 'Done'}. ${LONG}`;
    const before = run;
    run = workflowStep(run, { type: 'report', stage: r.stage, report: { outcome: r.outcome ?? 'done', to: r.outcome && r.outcome !== 'done' ? null : next, headline: r.headline ?? HEADLINES[r.stage] ?? 'Done', summary, evidence: [] } } as RunEvent, at).run;
    if (ran) {
      const done = (turns.get(r.stage) ?? 0) + 1 + (r.stage === 'review' ? 1 : 0);
      turns.set(r.stage, done);
      const now = spentAfter(ran, done);
      run = withTrySpend(before, run, () => ({ input: now.tokens.input, output: now.tokens.output, costUsd: now.costUsd }));
    }
  }
  // The stage it stands at now (under way, or waiting) began on its role's session too.
  if (run.at && run.at !== reports.at(-1)?.stage) begin(run.at, STAGES[run.at as keyof typeof STAGES].does);
  return run;
}

const THROUGH = (last: keyof typeof STAGES): Report[] => {
  const order = Object.keys(STAGES);
  return order.slice(0, order.indexOf(last) + 1).filter((s) => s !== 'approve').map((stage) => ({ stage }));
};

/** Seeds the scene once, into a fresh demo store. */
/** `runs`: the workspace's runs store, so its cached list and its listeners hear of them (a write past it would not show). */
/** `sessions`: the workspace, for the stage session whose permission request one run waits on. */
export async function seedFactoryRuns(target: FactoryRunsSeedTarget, runs: { put(run: Run): Promise<void> }, here: string, sessions?: FactoryRunsSessions, now = Date.now()): Promise<void> {
  await target.agentBook.setFactories(true);
  await target.agentBook.switch.whenRead();
  const { id: factory } = await target.factories.create({ name: 'Infrastructure Operations', projects: [] });
  const { id: workflowId } = await target.workflows.save(null, { name: 'Infrastructure Change Request', stages: STAGES }, factory);
  const { def, version } = await target.workflows.workflow(workflowId);
  const retried: Report[] = [...THROUGH('prepare'), { stage: 'review', outcome: 'failed', headline: 'Rollback instructions missing', summary: `Rollback instructions missing. ${LONG}` }, { stage: 'review' }];
  const seeded = [
    // Failed at its last check after a retried review: the report dialog's long text, a dashed retry arrow.
    play(def, version, workflowId, 'sample-run-failed', here, now - 3 * 60 * MINUTE, [...retried, { stage: 'confirm', outcome: 'blocked', headline: 'Review missing a commit ID', summary: `Review missing a commit ID. ${LONG}` }]),
    // Waiting here at the approval gate: Approve and Decline in the status card.
    play(def, version, workflowId, 'sample-run-gate', here, now - 40 * MINUTE, [...retried, { stage: 'confirm' }], 'Resize runner-b and enable two concurrent jobs.'),
    // Its last review waits on the permission request of its own session: the request and its choices in the split.
    ...(sessions ? [play(def, version, workflowId, 'sample-run-asking', here, now - 25 * MINUTE, [...retried, { stage: 'confirm', session: ASKING_SESSION, asking: 'Permission to verify the commit signature' }], 'Resize runner-d and enable two concurrent jobs.')] : []),
    // Under way on another computer: read only here, the live trace on its card.
    play(def, version, workflowId, 'sample-run-running', ELSEWHERE, now - 12 * MINUTE, THROUGH('verify'), 'Resize runner-c to 16 GiB.'),
  ];
  if (sessions) {
    await sessions.addSession({ id: ASKING_SESSION, title: 'Confirm the reviewed revision is eligible', agent: 'claude', startedIn: null, state: 'attention', note: 'Needs you · Run a command' });
    await sessions.setDetail(ASKING_SESSION, { messages: [
      { id: 'sample-ask-brief', author: 'you', time: '7:19', text: 'Confirm the reviewed revision is eligible.' },
      { id: 'sample-ask-card', author: 'agent', time: '7:19', text: '', input: PERMISSION },
    ], files: [], agentOutput: '' });
  }
  for (const run of seeded) await runs.put(run);
}
