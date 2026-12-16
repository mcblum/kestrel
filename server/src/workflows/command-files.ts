import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { COMMAND_INPUT_ENV as env, type CommandInput } from '../shared/workflow-command-input.ts';
import type { Run } from '../shared/workflow-run.ts';

export function commandScratch(dataDir: string): string {
  const scope = createHash('sha256').update(resolve(dataDir)).digest('hex');
  return join(tmpdir(), `kestrel-command-input-${userInfo().uid}-${scope}`);
}

export const clearCommandScratch = (folder: string) => rm(folder, { recursive: true, force: true, maxRetries: 3 });

export async function writeCommandFiles(root: string, run: Run, stage: string, project: string, input: CommandInput) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stat = await lstat(root);
  if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.uid !== userInfo().uid || (stat.mode & 0o077) !== 0))) {
    throw new Error('Workflow command scratch is not private to this user.');
  }
  const folder = await mkdtemp(join(root, 'run-'));
  const json = join(folder, 'arrival.json');
  const plain = join(folder, 'arrival.txt');
  const remove = () => clearCommandScratch(folder);
  try {
    await writeFile(json, JSON.stringify(input), { mode: 0o600, flag: 'wx' });
    await writeFile(plain, input.text, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    await remove();
    throw error;
  }
  return {
    remove,
    vars: {
      [env.json]: json,
      [env.text]: plain,
      [env.run]: run.id,
      [env.workflow]: run.def.name,
      [env.factory]: run.inFactory?.name ?? '',
      [env.factoryId]: run.inFactory?.id ?? '',
      [env.stage]: stage,
      [env.project]: project,
      ...approvedVars(run, stage),
    },
  };
}

/** What a command stage that `requires` a card gate's approval runs under (docs/designs/factory-cards.md, section 4). */
function approvedVars(run: Run, stage: string): Record<string, string> {
  const gate = run.def.stages[stage]?.requires;
  const approval = gate ? run.approvals?.[gate] : undefined;
  if (!approval || approval.role !== 'approve') return {};
  return { [env.approvedRevision]: approval.revision, ...(approval.plan ? { [env.approvedPlan]: approval.plan } : {}), ...(approval.operation ? { [env.approvedOperation]: approval.operation } : {}) };
}
