import { defineConfig } from 'vitest/config';
import { testWorkers } from './src/test-workers.ts';

// As many workers as the CPUs and memory this process may really use: a CI pod's cgroup limits, not the node's CPU
// count (test-workers.ts). On a laptop this is what Vitest picks by itself.
const { workers, line } = testWorkers();
if (process.env.CI) console.log(line);

export default defineConfig({
  test: {
    maxWorkers: workers,
    // Every test file's temp folders go into one folder of its own inside this run's folder, removed when the file
    // finishes; the run's folder is removed when the run ends (test-temp.ts, DEVELOPMENT.md "Test temp folders").
    globalSetup: ['./src/test-temp-global.ts'],
    // test-temp-setup.ts must stay first: it points TMPDIR at the test file's folder before anything makes one.
    // Git in tests never reads the developer's git config (test-git-env.ts).
    setupFiles: ['./src/test-temp-setup.ts', './src/test-git-env.ts'],
  },
});
