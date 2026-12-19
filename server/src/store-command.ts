import { dataDir } from '@kestrel/agent-host/data-dir';
import { storeCli } from './factories/store-cli.ts';
import { artifactsCli } from './artifacts/cli.ts';
import { COMMAND_INPUT_ENV } from '@kestrel/agent-contract/shared/workflow-command-input';

const [group, ...args] = process.argv.slice(2);
// The launcher a command stage has on PATH (factories/store-launch.ts): `kestrel store` and `kestrel artifacts`.
const context = { dataDir: dataDir(), node: process.env[COMMAND_INPUT_ENV.storeHost] === 'node' };
process.exitCode = group === 'artifacts' ? await artifactsCli(args, context) : await storeCli(group === 'store' ? args : ['--help'], context);
