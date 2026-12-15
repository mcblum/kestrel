import { dataDir } from './data-dir.ts';
import { agentCli } from './agent-cli.ts';
import { storeCli, STORE_USAGE } from './factories/store-cli.ts';
import { COMMAND_INPUT_ENV } from './shared/workflow-command-input.ts';

const [group, ...args] = process.argv.slice(2);
const context = { dataDir: dataDir(), node: process.env[COMMAND_INPUT_ENV.storeHost] === 'node' };
if (group === 'agent') process.exitCode = await agentCli(args, context);
else if (group === 'store') process.exitCode = await storeCli(args, context);
else {
  console.log(STORE_USAGE + '\nkestrel agent --help');
  if (group && !['--help', '-h'].includes(group)) process.exitCode = 2;
}
