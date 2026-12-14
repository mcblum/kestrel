import { dataDir } from './data-dir.ts';
import { storeCli } from './factories/store-cli.ts';
import { COMMAND_INPUT_ENV } from './shared/workflow-command-input.ts';

const [group, ...args] = process.argv.slice(2);
process.exitCode = await storeCli(group === 'store' ? args : ['--help'], {
  dataDir: dataDir(),
  node: process.env[COMMAND_INPUT_ENV.storeHost] === 'node',
});
