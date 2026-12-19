// Check workspace edges, including imports that never made it into package.json.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const folder = mkdtempSync(join(tmpdir(), 'nx-provider-graph-'));
try {
  const file = join(folder, 'graph.json');
  execFileSync('pnpm', ['exec', 'nx', 'graph', '--file', file, '--open=false'], { stdio: 'inherit' });
  const { graph: { nodes, dependencies } } = JSON.parse(readFileSync(file, 'utf8'));
  for (const [name, edges] of Object.entries(dependencies)) {
    if (!/^@kestrel\/(provider-|agent-(?:contract|host)$)/.test(name)) continue;
    for (const { target } of edges) {
      if (!nodes[target] || target === name) continue;
      const allowed = name.startsWith('@kestrel/provider-')
        ? ['@kestrel/agent-host', '@kestrel/agent-contract']
        : name === '@kestrel/agent-host'
          ? ['@kestrel/agent-contract']
          : ['@kestrel/git-defaults', '@kestrel/session-tags'];
      if (!allowed.includes(target)) throw new Error(`Invalid provider dependency: ${name} → ${target}`);
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
