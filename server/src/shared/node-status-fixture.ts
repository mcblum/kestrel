// A worker node's status as the server builds it, for the tests of `kestrel node configure` (node-configure.ts, setup-flow.ts).
import type { Agent } from '@kestrel/agent-contract/model';
import { EMPTY_GIT_SETTINGS, type NodeGitSettings } from '@kestrel/agent-contract/shared/node-git';
import { gitStatusOf } from '@kestrel/agent-contract/shared/node-git-status';
import type { Lingering } from '@kestrel/agent-contract/shared/node-service';
import { nodeStatusOf, type NodeStatus } from '@kestrel/agent-contract/shared/node-status';
import type { NodeBrowserStatus } from '@kestrel/agent-contract/shared/node-browser-state';

export const READY_GIT: NodeGitSettings = {
  ...EMPTY_GIT_SETTINGS,
  key: { fingerprint: 'SHA256:abc', madeAt: 1 },
  name: 'Dana',
  email: 'dana@example.com',
  signing: 'off',
  hosts: { 'github.com': { answer: 'works', at: 1 } },
  tools: { gh: { installed: true, by: 'kestrel', version: '2.96.0', signedIn: ['github.com'], notSignedIn: [] }, glab: null },
};

/** A node's status as the server builds it, with the facts a test changes. */
/** The browser as `status` carries it once `kestrel node browser` installed it. */
export const READY_BROWSER: NodeBrowserStatus = { ready: true, source: 'pinned', program: '/home/node/.kestrel/browser/chromium_headless_shell-1/chrome-headless-shell-linux64/chrome-headless-shell', version: '159.0.8154.6', why: null };
/** And before. */
export const NO_BROWSER: NodeBrowserStatus = { ready: false, source: null, program: null, version: null, why: 'Not installed. Run "kestrel node browser" to install it.' };

export function statusFor({ inAccount = true, removed = false, canRun = ['claude', 'codex', 'opencode'] as Agent[], git = READY_GIT, keyIsThere = true, lingering = 'on' as Lingering, sandbox = true, browser = READY_BROWSER } = {}): NodeStatus {
  return nodeStatusOf({
    version: '0.0.35',
    kind: 'node',
    platform: 'linux',
    name: 'Worker node 1',
    connect: {
      enabled: true,
      unavailable: null,
      account: inAccount ? { state: 'signed-in', email: 'dana@example.com' } : { state: 'signed-out', reason: null },
      link: inAccount ? { state: 'connected', since: 1 } : { state: 'off' },
      inAccount,
      removed,
      storage: 'file',
    },
    agents: ['claude', 'codex', 'opencode'],
    availability: { available: canRun, notes: {} },
    sandbox: sandbox ? { available: true } : { available: false, reason: 'bubblewrap and socat were not both installed when the node started.' },
    git: gitStatusOf(git, keyIsThere),
    browser,
    host: { user: 'nodeuser', lingering, service: { manager: 'systemd', installed: true, active: true, mainPid: 1 }, disk: { path: '/home/node/.kestrel', freeBytes: 1e10 }, bundle: null },
    pid: 1,
  });
}

