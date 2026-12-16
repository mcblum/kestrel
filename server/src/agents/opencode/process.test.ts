import { expect, it } from 'vitest';
import { launchCommand } from './process.ts';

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
