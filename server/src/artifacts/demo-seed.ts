// The artifacts scene (KESTREL_DEMO=1 KESTREL_DEMO_SCENE=artifacts; `pnpm demo --artifacts`): the demo workspace with a
// library of artifacts to try the folder rail, the table and grid with previews, long names and expiry by hand. Folders
// in the account and in two projects (one nested, one holding many reports), every preview kind, and expiry dates soon
// and later. Sample data only: nothing is sent anywhere.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ArtifactMaker, ArtifactScope } from '@kestrel/agent-contract/artifacts';
import type { ArtifactStore } from './store.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const repoFile = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

/** A file of the checkout's own sample pictures and PDFs; null when this checkout does not have it. */
function repoBytes(path: string): Buffer | null {
  const file = repoFile(path);
  return existsSync(file) ? readFileSync(file) : null;
}

const account: ArtifactScope = { kind: 'account' };
/** A demo project by its id here; the store keeps the account-wide project id, which the caller resolves. */
const project = (id: string): ArtifactScope => ({ kind: 'project', project: id });

const claude: ArtifactMaker = { kind: 'session', session: 'demo-artifacts-claude', agent: 'claude', title: 'Check the release candidate' };
const codex: ArtifactMaker = { kind: 'session', session: 'demo-artifacts-codex', agent: 'codex', title: 'Compare provider behaviour' };
const run: ArtifactMaker = { kind: 'run', run: 'demo-run-184', stage: 'Verify', session: null, title: 'Run 184' };
const you: ArtifactMaker = { kind: 'user' };

const report = (title: string, lines: readonly string[]) => Buffer.from(`# ${title}\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`);

/** A small but real zip: one stored file, so its kind is an archive. */
function sampleZip(): Buffer {
  const name = Buffer.from('runner/README.txt');
  const body = Buffer.from('Sample runner tools for the Kestrel demo.\n');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(10, 4);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(body.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(10, 6);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(body.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

interface Sample {
  scope: ArtifactScope;
  name: string;
  bytes: Buffer | null;
  by: ArtifactMaker;
  /** From now, in milliseconds. */
  expiresIn?: number;
  /** Saved, then removed, so Removed has something to show. */
  removed?: boolean;
  description?: string;
}

function samples(): Sample[] {
  const findings: Sample[] = Array.from({ length: 14 }, (_, i) => ({
    scope: project('platform'),
    name: `Findings/Provider compatibility - ${['3e6427a6-de9c-44b4-815a-69cf1b4462e1', '907de9a7-da5e-4ba0-9520-a9188eb260e5', '79fddf3c-ed9f-4cd4-9d93-b3cb0770a84a'][i % 3]}-${i + 1}.md`,
    bytes: report(`Provider compatibility, check ${i + 1}`, ['Claude: all tools answered', `Codex: ${40 + i} of 48 checks passed`, 'OpenCode: session resumed after restart']),
    by: run,
    expiresIn: i < 2 ? 5 * HOUR : 14 * DAY,
  }));
  const december: Sample[] = Array.from({ length: 4 }, (_, i) => ({
    scope: project('platform'),
    name: `Findings/December/Nightly check ${i + 18} December.md`,
    bytes: report(`Nightly check, ${i + 18} December`, ['48 checks passed', 'No new warnings']),
    by: run,
    expiresIn: 30 * DAY,
  }));
  return [
    { scope: project('platform'), name: 'Alpine ridge.png', bytes: repoBytes('design/artifacts/ridge-1.png'), by: claude },
    { scope: project('platform'), name: 'Release notes.pdf', bytes: repoBytes('design/artifacts/notes-1.pdf'), by: run, expiresIn: DAY },
    { scope: project('platform'), name: 'Deployment guide.md', bytes: Buffer.from('# Deployment guide\n\nDeploy the signed package to staging. Check the build number before promoting it.\n\n## Verify the release\n\nRun the smoke test and read its log.\n'), by: you },
    { scope: project('platform'), name: 'provider-checks.json', bytes: Buffer.from(`${JSON.stringify({ provider: 'codex', checks: ['startup', 'tools', 'resume'], passed: 47, failed: 1 }, null, 2)}\n`), by: codex, expiresIn: 40 * DAY },
    { scope: project('platform'), name: 'Smoke test.log', bytes: Buffer.from('09:12:01 Starting runner\n09:12:02 Workspace ready\n09:12:03 Connected to host\n09:12:05 48 checks passed\n'), by: run },
    { scope: project('platform'), name: 'smoke.sh', bytes: Buffer.from('#!/bin/sh\nset -eu\ncurl -fsS "$SERVICE_URL/health"\necho ok\n'), by: codex },
    ...findings,
    ...december,
    { scope: project('bellbird'), name: 'Reports/Onboarding screens.png', bytes: repoBytes('ui/src/preview/tides/0-Light.png'), by: claude },
    { scope: project('bellbird'), name: 'Reports/Onboarding screens, dark.png', bytes: repoBytes('ui/src/preview/tides/0-Dark.png'), by: claude },
    { scope: project('bellbird'), name: 'Reports/Search usability study, notes from five interviews and what to change first.md', bytes: report('Search usability study', ['Three of five looked for search first', 'Filters were missed below the fold']), by: you },
    { scope: account, name: 'Runner tools.zip', bytes: sampleZip(), by: claude },
    { scope: account, name: 'Infrastructure/Runner and worker permissions.md', bytes: report('Runner and worker permissions', ['Workers run as their own user', 'Deploy keys are read only']), by: codex },
    { scope: project('platform'), name: 'Findings/Provider compatibility - superseded draft.md', bytes: report('Superseded draft', ['Replaced by check 1']), by: run, removed: true },
    { scope: project('platform'), name: 'Old smoke test.log', bytes: Buffer.from('08:00:01 Starting runner\n08:00:09 3 checks failed\n'), by: run, removed: true },
    { scope: account, name: 'Infrastructure/Last week digest.md', bytes: report('Last week digest', ['One release']), by: run, removed: true },
    { scope: account, name: 'Infrastructure/Weekly digest.md', bytes: report('Weekly digest', ['Two releases', 'One rollback, recovered in four minutes']), by: run, expiresIn: 2 * HOUR },
  ];
}

/**
 * Save the scene's artifacts into `store`. Files the checkout lacks (a picture, a PDF) are left out. `projectId` turns a
 * demo project's id here into the id an artifact's scope carries (kestrel-vault/projects.ts), so its name shows.
 */
export async function seedDemoArtifacts(store: Pick<ArtifactStore, 'save' | 'remove'>, projectId: (localId: string) => string = (id) => id, now: number = Date.now()): Promise<number> {
  let saved = 0;
  for (const sample of samples()) {
    if (!sample.bytes) continue;
    const scope: ArtifactScope = sample.scope.kind === 'project' ? { kind: 'project', project: projectId(sample.scope.project) } : sample.scope;
    const { record } = await store.save({ scope, name: sample.name, bytes: sample.bytes, by: sample.by, ...(sample.expiresIn ? { expires: now + sample.expiresIn } : {}) });
    if (sample.removed) await store.remove(record.id);
    saved++;
  }
  return saved;
}
