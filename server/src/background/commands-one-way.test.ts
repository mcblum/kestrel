// The server's short commands are started one way (@kestrel/agent-host/commands): by a small helper process, never by
// the server itself, whose thread every start from its own size holds for tens of milliseconds. A module that starts a
// program itself is on this list with its reason, or fails here.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');

const DIRECT: Record<string, string> = {
  // The helper itself.
  'packages/agent-host/src/commands/command-helper.ts': 'starts the helper',
  'packages/agent-host/src/commands/run-command.ts': 'starts a command when there is no helper: a small process, or none could be started',
  'packages/agent-host/src/agents/process-group.ts': 'a type only',
  // Programs that live on and are talked to over their own pipes, started once each.
  'packages/provider-codex/src/adapter/process.ts': 'an agent server',
  'packages/provider-codex/src/adapter/title.ts': 'an agent asked over its own pipes',
  'packages/provider-opencode/src/adapter/process.ts': 'an agent server',
  'packages/agent-contract/src/agent-sign-in/sign-in.ts': 'a sign-in the person answers while it runs',
  'server/src/project-scripts/run.ts': 'a project script, its output streamed, in a process group of its own',
  'server/src/setup-actions/io.ts': 'a set-up action, its output streamed',
  'server/src/sim-process.ts': 'the simulator helper (a Mac, where a start does not hold the thread)',
  'server/src/keep-awake/hold.ts': 'holds the computer awake for as long as it runs',
  'server/src/connect/card-files.ts': 'a bounded reader whose output is cut while it runs',
  // Must outlive the server or not be cut off by its end.
  'server/src/agents/cli-install.ts': 'npm replacing a program, never interrupted',
  'server/src/node-update/runner.ts': 'the node update, which outlives this server',
  // Typed in a terminal, in a small process of its own.
  'server/src/node-control/agents-programs.ts': 'a terminal command',
  'server/src/node-control/upgrade.ts': 'a terminal command',
  'server/src/node-control/setup-terminal.ts': 'a terminal command',
  'server/src/node-control/logs.ts': 'a terminal command',
  // Sample data and tests.
  'server/src/seed-demo.ts': 'makes the demo repositories',
  'server/src/test-repo.ts': 'tests',
  'server/src/delegate-elsewhere/across-test-support.ts': 'tests',
  'server/src/followups/combine-test-support.ts': 'tests',
};

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    if (name === 'node_modules' || name === 'dist') return [];
    if (statSync(join(ROOT, rel)).isDirectory()) return sources(rel);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [rel] : [];
  });
}

it('starts programs only through the command helper, or says why not', () => {
  const direct = [...sources('server/src'), ...readdirSync(join(ROOT, 'packages')).flatMap((p) => sources(`packages/${p}/src`))]
    .filter((file) => /(from|import\(|require\()\s*['"](node:)?child_process['"]/.test(readFileSync(join(ROOT, file), 'utf8').replace(/`[^`]*`/g, '``')));
  expect(direct.filter((file) => !DIRECT[file]), 'Run it with runCommand or commandAnswer from @kestrel/agent-host/commands').toEqual([]);
  expect(Object.keys(DIRECT).filter((file) => !direct.includes(file)), 'No longer starts anything itself: take it off the list').toEqual([]);
});
