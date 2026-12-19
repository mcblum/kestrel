import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startGate } from '@kestrel/provider-opencode/adapter/one-at-a-time';
import { launchCommand, opencodeLauncher } from '@kestrel/provider-opencode/adapter/process';

it.each(['opencode server listening on', 'server listening on'])('detects OpenCode readiness from "%s"', async (banner) => {
  const url = 'http://127.0.0.1:59132';
  const output = `plugin server listening on http://127.0.0.1:9000\n${banner} ${url}`;
  const server = await launchCommand(process.execPath, ['-e', 'console.log(process.argv[1]); setTimeout(() => {}, 1000)', output], {
    env: process.env,
    config: {},
    pure: false,
    onExit: () => {},
  });
  server.kill();
  expect(server.url).toBe(url);
});

it.skipIf(process.platform === 'win32')('asks the version and starts the server without the launch token or an inherited configuration, its own folder first on PATH', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kestrel-oc-env-'));
  const log = join(dir, 'seen');
  const binary = join(dir, 'opencode');
  writeFileSync(binary, `#!/bin/sh
echo "$1|token=\${KESTREL_TOKEN-none}|config=\${OPENCODE_CONFIG_CONTENT-none}|path=\${PATH%%:*}" >> "${log}"
case "$1" in
  --version) echo "opencode v2.5.1" ;;
  serve) echo "server listening on http://127.0.0.1:1"; exec sleep 5 ;;
esac
`);
  chmodSync(binary, 0o755);
  const env = { PATH: process.env.PATH, HOME: dir, KESTREL_OPENCODE_BINARY: binary, KESTREL_TOKEN: 'launch-token', OPENCODE_CONFIG_CONTENT: '{"theirs":true}' };
  const server = await opencodeLauncher(startGate(null))({ env, config: { autoupdate: false }, pure: true, onExit: () => {} });
  server.kill();
  expect(server.major).toBe(2);
  expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual([`--version|token=none|config=none|path=${dir}`, `serve|token=none|config={"update":"disable"}|path=${dir}`]);
});
