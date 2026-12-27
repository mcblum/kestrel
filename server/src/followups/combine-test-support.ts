// A followup's run whose workers commit real work, for the tests of bringing it together: what each session does is
// scripted, and the branches, worktrees and merges are git's own.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlanCombine, RunPolicy } from '@kestrel/agent-contract/core';
import { DEFAULT_POLICY } from '@kestrel/factories';
import { scriptedBox } from '../agents/scripted-plan.ts';
import { PullRequestStore } from '../pull-requests/store.ts';
import type { Turn } from '../test-agent.ts';
import { ask, planDesk, repo, reviewed, rowOf, saved, settle, type PlanDesk } from './plan-test-support.ts';

export const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
export const commit = (cwd: string, file: string, text: string, subject: string): void => {
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '-A');
  git(cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', subject);
};

export type Script = (turn: Turn, cwd: string) => void | Promise<void>;
export interface Shop extends PlanDesk {
  /** What the combining session does; it merges everything and hands it in unless a test says otherwise. */
  combine: Script;
  /** What an orchestrator does in a turn; nothing unless a test says otherwise. */
  lead: Script;
  /** What a worker leaves in its worktree, by its item. */
  work: Record<string, (cwd: string) => void>;
  answers: string[];
}

/** Merges every commit it was given, the later side winning a conflict. */
export const merge = (turn: Turn, cwd: string): void => {
  const parts = JSON.parse(turn.text.split('\n').at(-1)!) as { commit: string }[];
  for (const { commit: sha } of parts) git(cwd, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'merge', '-q', '--no-edit', '-X', 'theirs', sha);
};
export const handIn = async (s: Shop, turn: Turn): Promise<void> => void s.answers.push((await turn.options.tools.followupCombine({ finished: { title: 'Release', checks: 'All tests pass.' } })).text);

/** The desks opened by a test, closed after it. */
const open: PlanDesk[] = [];
export const closeAll = (): void => { for (const d of open.splice(0)) d.service.close(); };

/** `forgets`: what the orchestrator does not bring together is left to Kestrel; otherwise a test asks for each combination itself. */
export function wired(d: PlanDesk, { forgets = false } = {}): Shop {
  open.push(d);
  if (!forgets) void d.runs.unasked.close();
  d.runtime.watchRequestAttention(new PullRequestStore(() => 0));
  const s: Shop = Object.assign(d, { work: {}, lead: () => undefined, answers: [], combine: async (turn: Turn, cwd: string) => { merge(turn, cwd); await handIn(s, turn); } });
  d.fake.script = async (turn) => {
    const cwd = turn.options.directory;
    if (turn.text.startsWith('Bring the finished work')) return s.combine(turn, cwd);
    if (turn.text.includes('You orchestrate')) return s.lead(turn, cwd);
    const box = scriptedBox(turn.text);
    if (!box) return;
    for (const key of box.items) {
      const { text } = (await rowOf(s, box.followup)).items.find((i) => i.key === key)!;
      (s.work[text] ?? ((at: string) => commit(at, `${text}.txt`, `${text}\n`, `feat: ${text}`)))(cwd);
      await turn.options.tools.followupCheck({ followup: box.followup, item: key, ...(box.items.length === 1 && text !== 'Notes' ? { result: `Did ${text}.` } : {}) });
    }
  };
  return s;
}

export const step = (name: string, project?: string) => ({ steps: [{ name, by: 'session' as const, items: [name], ...(project ? { project } : {}) }] });
/** A run of one item per track in one project, not confirmed yet. */
export async function shop(items: string[], policy: Partial<RunPolicy> = {}, s: Shop = wired(planDesk())) {
  const project = await repo(s, 'Shop');
  const id = await saved(s, items, project.id);
  const lead = await reviewed(s, id, { tracks: items.map((i) => step(i)) });
  await s.service.plan(id, (plan) => ({ ...plan!, policy: { ...DEFAULT_POLICY, review: false, ...policy } }));
  return { s, id, lead, project };
}
export const start = async (s: PlanDesk, id: string, items?: string[]): Promise<void> => {
  if (items) await ask(s, id, { do: 'pick', items: (await rowOf(s, id)).items.flatMap((i) => (items.includes(i.text) ? [] : [i.key!])), on: false });
  const row = await rowOf(s, id);
  const { granted: _granted, notes: _notes, ...policy } = row.plan!.policy!;
  await ask(s, id, { do: 'start', items: Object.entries(row.plan!.picks).filter(([k, p]) => p === 'on').map(([k]) => k), policy });
  await settle(s);
};
/** The orchestrator's own call, in a turn the user did not start. */
export const call = async (s: PlanDesk, lead: string, args: Parameters<Turn['options']['tools']['followupCombine']>[0] = {}) => {
  const said = await s.runtime['toolHost'](lead).followupCombine(args);
  await settle(s);
  return said;
};
export const combines = async (s: PlanDesk, id: string): Promise<PlanCombine[]> => Object.values((await rowOf(s, id)).plan!.combines ?? {}).sort((a, b) => a.at - b.at);
export const branchOf = async (s: PlanDesk, id: string) => (await s.workspace.state()).sessions.find((x) => x.id === id)!;
export const flowOf = async (s: PlanDesk, id: string) => (await s.workspace.prWorkflowRecords())[id];
