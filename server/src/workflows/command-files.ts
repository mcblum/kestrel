import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { COMMAND_INPUT_ENV as env, type CommandInput } from '@kestrel/agent-contract/workflows';
import type { Run } from '@kestrel/agent-contract/workflows';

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
  const report = join(folder, 'report.txt');
  const output = join(folder, 'output.json');
  const handsOver = !!run.def.stages[stage]?.outputs;
  const remove = () => clearCommandScratch(folder);
  try {
    await writeFile(json, JSON.stringify(input), { mode: 0o600, flag: 'wx' });
    await writeFile(plain, input.text, { mode: 0o600, flag: 'wx' });
    await writeFile(report, '', { mode: 0o600, flag: 'wx' });
    if (handsOver) await writeFile(output, '', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    await remove();
    throw error;
  }
  return {
    remove,
    folder,
    /** What the command wrote to its report file, at most `max` bytes, read before the folder is removed. */
    readReport: (max: number) => readBounded(report, max),
    /** What the command wrote to its output file, or null when that is more than `max` bytes; read before the folder is removed. */
    readOutput: async (max: number): Promise<string | null> => {
      const size = (await lstat(output).catch(() => null))?.size ?? 0;
      return size > max ? null : readBounded(output, max);
    },
    vars: <Record<string, string>>{
      [env.report]: report,
      ...(handsOver ? { [env.output]: output } : {}),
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

/** The start of a file, at most `max` bytes; empty when it cannot be read (the command removed or replaced it). */
async function readBounded(path: string, max: number): Promise<string> {
  const file = await open(path, 'r').catch(() => null);
  if (!file) return '';
  try {
    const buffer = Buffer.alloc(max);
    const { bytesRead } = await file.read(buffer, 0, max, 0);
    // A cut in the middle of a character drops that character rather than drawing a replacement mark.
    return buffer.subarray(0, bytesRead).toString('utf8').replace(/\uFFFD+$/, '');
  } catch {
    return '';
  } finally {
    await file.close().catch(() => {});
  }
}
