// A Vitest reporter that notes how long each test file took, its imports and setup included (test-times.mjs).
import { relative } from 'node:path';
import { note } from './test-times.mjs';

export default class {
  onInit(vitest) {
    this.root = vitest.config.root;
    this.started = performance.now();
  }

  onTestModuleEnd(module) {
    const { environmentSetupDuration, prepareDuration, collectDuration, setupDuration, duration } = module.diagnostic();
    const spent = environmentSetupDuration + prepareDuration + collectDuration + setupDuration + duration;
    note('file', relative(this.root, module.moduleId).replaceAll('\\', '/'), spent / 1000);
  }

  onTestRunEnd() {
    note('wall', 'files', (performance.now() - this.started) / 1000);
  }
}
