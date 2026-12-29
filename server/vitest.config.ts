import { relative } from 'node:path';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { assign, readTimes } from '../scripts/ci/test-parts.mjs';
import { testWorkers } from './src/test-workers.ts';

// As many workers as the CPUs and memory this process may really use: a CI pod's cgroup limits, not the node's CPU
// count (test-workers.ts). On a laptop this is what Vitest picks by itself.
const { workers, line } = testWorkers();
if (process.env.CI) console.log(line);

// CI's parts (`--shard`) share the files by how long they took lately (scripts/ci/checks.mjs), and start with the longest.
// Without recorded times both are Vitest's own.
const { KESTREL_SPLIT_TIMES, KESTREL_SPLIT_START, CI_PIPELINE_CREATED_AT } = process.env;
const times = KESTREL_SPLIT_TIMES ? readTimes(KESTREL_SPLIT_TIMES, 'server', CI_PIPELINE_CREATED_AT) : null;

class ByRecordedTime extends BaseSequencer {
  private byFile(specs: TestSpecification[]) {
    return new Map(specs.map((spec) => [relative(this.ctx.config.root, spec.moduleId).replaceAll('\\', '/'), spec]));
  }

  override async shard(specs: TestSpecification[]) {
    const shard = this.ctx.config.shard;
    if (!times || !shard) return super.shard(specs);
    const files = this.byFile(specs);
    const pinned = { part: 1, seconds: Number(KESTREL_SPLIT_START ?? 0) };
    return assign([...files.keys()], times, shard.count, { pinned })[shard.index - 1]!.files.map((file) => files.get(file)!);
  }

  override async sort(specs: TestSpecification[]) {
    if (!times) return super.sort(specs);
    const files = this.byFile(specs);
    // One part's worth: the longest first, and a file nobody has timed where an average one goes.
    return assign([...files.keys()], times, 1)[0]!.files.map((file) => files.get(file)!);
  }
}

export default defineConfig({
  test: {
    sequence: { sequencer: ByRecordedTime },
    maxWorkers: workers,
    // Every test file's temp folders go into one folder of its own inside this run's folder, removed when the file
    // finishes; the run's folder is removed when the run ends (test-temp.ts, DEVELOPMENT.md "Test temp folders").
    globalSetup: ['./src/test-temp-global.ts'],
    // test-temp-setup.ts must stay first: it points TMPDIR at the test file's folder before anything makes one.
    // Git in tests never reads the developer's git config (test-git-env.ts).
    setupFiles: ['./src/test-temp-setup.ts', './src/test-git-env.ts'],
  },
});
