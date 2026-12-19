import { access, stat, statfs } from 'node:fs/promises';
import { constants } from 'node:fs';
import { posix, win32 } from 'node:path';
import { resolveEnv } from '../project-env/resolve.ts';
import { runScript } from '../project-scripts/run.ts';
import type { SessionRuntime } from '../runtime.ts';
import { chosenFolder } from '../runtime/projects.ts';
import type { Workspace } from '../workspace.ts';
import { LOCAL_JOB_MACHINE, type Job } from '../shared/account-jobs.ts';
import type { Platform } from '@kestrel/agent-contract/shared/platform';
import type { KestrelKind } from '@kestrel/agent-contract/shared/host-kind';
import { preflightAgent, preflightCommand, preflightDisk, preflightNeed, preflightProject, preflightStarts } from '../shared/job-preflight.ts';
import type { NodeClones } from '../connect/dispatcher.ts';
import { checkClone } from '../project-clone/checks.ts';
import { CLONE_DISK_MIN_BYTES, cloneTargetOf, cloningNote } from '@kestrel/agent-contract/shared/project-clone';
import { doesNotHave } from '@kestrel/agent-contract/shared/start-computer';

async function findProject(workspace: Workspace, job: Job) {
  const state = await workspace.state();
  const projects = state.projects.filter((project) => !project.away);
  let project = projects.find((project) => project.id === job.def.project);
  for (const candidate of projects) {
    if (project) break;
    if ((await workspace.repos.ofProject(candidate)).includes(job.def.project)) project = candidate;
  }
  const matchingFolder = project && project.id !== job.def.project
    ? (await Promise.all(project.folders.filter((folder) => folder.isGit).map(async (folder) => ({
        folder, keys: await workspace.repos.ofFolder(folder.path),
      })))).find(({ keys }) => keys.includes(job.def.project))?.folder
    : undefined;
  const folder = project && (matchingFolder ?? chosenFolder(project, null));
  return { project, folder };
}

async function onPath(name: string, env: Record<string, string>, platform: Platform) {
  const { delimiter, join } = platform === 'windows' ? win32 : posix;
  const path = (env.PATH ?? process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const extensions = platform === 'windows' ? (env.PATHEXT ?? process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';') : [];
  const names = [name, ...extensions.map((extension) => name + extension)];
  const probes = path.flatMap((dir) => names.map(async (command) => {
    const file = join(dir, command);
    if (!(await stat(file)).isFile()) throw new Error('Expected an executable file.');
    await access(file, constants.X_OK);
  }));
  return await Promise.any(probes).then(() => true, () => false);
}

async function checkLine(script: string, cwd: string, env: Record<string, string>) {
  const result = await runScript({ kind: 'setup', script, cwd, vars: env, timeoutMs: 10_000 });
  if (result.status === 'ok') return preflightCommand('passed');
  let detail = result.tail || ('reason' in result ? result.reason : '');
  for (const value of Object.values(env).filter(Boolean).sort((a, b) => b.length - a.length)) detail = detail.replaceAll(value, '[redacted]');
  return preflightCommand('failed', detail.slice(-1000));
}

export interface PreflightOptions {
  hostKind: KestrelKind;
  hostPlatform: Platform;
  computer: string | null;
  name: string;
  keptOff: readonly string[];
  clones?: NodeClones | null;
  remote?: boolean;
}

export async function preflight(workspace: Workspace, runtime: SessionRuntime, job: Job, options: PreflightOptions) {
  const { computer, hostKind, hostPlatform, clones, name, keptOff } = options;
  const allowed = (!options.remote && (!computer || job.head.by === computer || job.head.by === LOCAL_JOB_MACHINE)) ||
    (await runtime.remoteStarts.prefs()).allowed;
  const updating = runtime.nodeUpdate?.refusal();
  const lines = [preflightStarts(allowed)];
  const model = job.def.preset ? (await runtime.whoDoesWhat.current()).presets.find((preset) => preset.id === job.def.preset) : job.def;
  const agents = await runtime.agentAvailability();
  const agent = model?.agent;
  const agentOk = !updating && !!agent && agents.available.includes(agent);
  lines.push(preflightAgent(agentOk, updating ?? (agent ? agents.notes[agent] : 'The job’s model preset is unavailable on this computer.')));
  const { project, folder } = await findProject(workspace, job);
  let clone;
  let projectDetail = folder ? undefined : doesNotHave(name, job.def.project);
  if (!folder && hostKind === 'node' && clones) {
    const { projects } = await workspace.view();
    const target = cloneTargetOf(projects, job.def.project) ?? projects.find((p) => p.away && p.elsewhere?.repos.includes(job.def.project));
    if (target) {
      try {
        const plan = await checkClone(target, { node: name, keptOff, probe: clones.probe });
        projectDetail = cloningNote(plan.repos.map(({ key }) => key));
        clone = { note: projectDetail, project: (signal?: AbortSignal) => clones.cloner.projectFor(plan, { signal }) };
      } catch (error) {
        projectDetail = error instanceof Error ? error.message : projectDetail;
      }
    }
  }
  lines.push(preflightProject(!!folder || !!clone, projectDetail));
  const room = folder ? await statfs(folder.path).then(({ bavail }) => bavail > 0, () => false) : !!clones && hostKind === 'node' && clones.probe.freeBytes() >= CLONE_DISK_MIN_BYTES;
  lines.push(preflightDisk(room));
  const { env } = project && folder ? await resolveEnv(await runtime.projectEnv.all(), project.id, folder.path) : { env: {} };
  for (const command of job.def.needs) {
    const found = await onPath(command, env, hostPlatform);
    lines.push(preflightNeed(command, found));
  }
  if (job.def.check) {
    lines.push(!allowed ? preflightCommand('blocked')
      : folder ? await checkLine(job.def.check, folder.path, env)
      : preflightCommand(clone ? 'clone' : 'missing'));
  }
  return { lines, model, project, folder, clone, env };
}

/** Whether a job's own command says yes (exit 0), run as its check is: in the project's folder, with its environment, under the same time limit. */
export async function commandPasses(script: string, cwd: string, env: Record<string, string>): Promise<boolean> {
  return (await runScript({ kind: 'setup', script, cwd, vars: env, timeoutMs: 10_000 })).status === 'ok';
}
