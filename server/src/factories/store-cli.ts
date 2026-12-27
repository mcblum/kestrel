import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stdin } from 'node:process';
import { askNode } from '../node-control/client.ts';
import { nodeSocketPath } from '../node-control/socket-path.ts';
import { COMMAND_INPUT_ENV } from '@kestrel/agent-contract/workflows';
import { storeOperation, type StoreOperation } from '@kestrel/agent-contract/factories';
import { STORE_BATCH_BYTES_MAX, STORE_BATCH_MAX, STORE_VALUE_WORDS } from '@kestrel/agent-contract/factories';

export const STORE_USAGE = `kestrel store <list [collection] [--fields a,b] [--count] [--offset n]|get collection id|put collection id [field=value ...] [--stdin (a JSON object of fields)] [--remove a,b] [--expect changedAt|none]|put collection --stdin (a JSON array of {id, fields?, remove?, expect?})|delete collection [id]> [--factory name]. A value is ${STORE_VALUE_WORDS}; what is not JSON is taken as text. --remove takes fields off the record; field=null sets JSON null. --expect none (null in a batch) refuses an id that already has a record. A list answer with next continues at --offset next.`;
export const STORE_LAUNCH_FILE = 'store-launch.json';

function jsonValue(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

async function readStdin(source: AsyncIterable<string | Buffer>): Promise<unknown> {
  let text = '';
  for await (const chunk of source) {
    text += chunk;
    if (Buffer.byteLength(text) > STORE_BATCH_BYTES_MAX) throw new Error(`The JSON input is larger than ${STORE_BATCH_BYTES_MAX / (1024 * 1024)} MB.`);
  }
  return JSON.parse(text);
}

async function request(args: readonly string[], env: NodeJS.ProcessEnv, source: AsyncIterable<string | Buffer>): Promise<StoreOperation> {
  const [op, ...rest] = args;
  if (!op) throw new Error(STORE_USAGE);
  const positional: string[] = [];
  const flags: Record<string, unknown> = {};
  let fromStdin = false;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (word === '--json') continue;
    if (word === '--descending') { flags.descending = true; continue; }
    if (word === '--stdin') { fromStdin = true; continue; }
    if (word === '--count') { flags.count = true; continue; }
    if (!word.startsWith('--')) { positional.push(word); continue; }
    const value = rest[++i];
    if (value === undefined) throw new Error(`Give a value after ${word}.`);
    switch (word) {
      case '--factory': flags.factory = value; break;
      case '--sort': flags.sort = value; break;
      case '--limit': flags.limit = Number(value); break;
      case '--offset': flags.offset = Number(value); break;
      case '--expect': flags.expect = value === 'none' ? null : Number(value); break;
      case '--changed-since': flags.changedSince = Number(value); break;
      case '--remove': flags.remove = [...(flags.remove as string[] | undefined ?? []), ...value.split(',').map((name) => name.trim()).filter(Boolean)]; break;
      case '--fields': flags.fields = value ? value.split(',').map((name) => name.trim()).filter(Boolean) : []; break;
      case '--set': flags.filter = { field: value, set: true }; break;
      case '--not-set': flags.filter = { field: value, set: false }; break;
      case '--where': {
        const at = value.indexOf('=');
        if (at < 1) throw new Error('Give --where field=value.');
        flags.filter = { field: value.slice(0, at), equals: jsonValue(value.slice(at + 1)) };
        break;
      }
      default: throw new Error(`Unknown option ${word}.`);
    }
  }
  const [collection, id, ...entries] = positional;
  const stageFactory = env[COMMAND_INPUT_ENV.factoryId] || env[COMMAND_INPUT_ENV.factory];
  const factory = stageFactory || flags.factory;
  if (stageFactory && flags.factory && flags.factory !== stageFactory && flags.factory !== env[COMMAND_INPUT_ENV.factory]) {
    throw new Error('A command stage uses the store of its own factory.');
  }
  delete flags.factory;
  if ((op === 'list' && id !== undefined) || (op !== 'put' && entries.length) || (op !== 'put' && fromStdin)) throw new Error(STORE_USAGE);
  if (op === 'put' && fromStdin && id === undefined) {
    // Many records in one call: a JSON array of {id, fields, expect?}, written in one transaction.
    if (flags.remove || flags.expect !== undefined) throw new Error('For many records, give each its own "remove" and "expect" in the JSON.');
    if (Object.keys(flags).length) throw new Error(STORE_USAGE);
    const parsed = storeOperation.safeParse({ op: 'put-many', factory, collection, records: await readStdin(source) });
    if (!parsed.success) throw new Error(`Give a JSON array of 1 to ${STORE_BATCH_MAX} records, each {"id": "...", "fields": {...}} with an optional "remove" and "expect".`);
    return parsed.data;
  }
  // With only --remove there is nothing to set, and a record that is not there is not made.
  const fields = op === 'put' && (fromStdin || entries.length || !flags.remove) ? fromStdin ? await readStdin(source) : Object.fromEntries(entries.map((entry) => {
    const at = entry.indexOf('=');
    if (at < 1) throw new Error('Give field=value for each field, or use --stdin for a JSON object.');
    return [entry.slice(0, at), jsonValue(entry.slice(at + 1))];
  })) : undefined;
  if (fromStdin && entries.length) throw new Error('Use --stdin or field=value arguments.');
  const parsed = storeOperation.safeParse({ op, factory, collection, ...flags,
    ...(op === 'list' ? {} : { id }), ...(fields === undefined ? {} : { fields }),
  });
  if (!parsed.success) throw new Error(STORE_USAGE);
  return parsed.data;
}

async function desktop(dataDir: string, input: StoreOperation, writer: string): Promise<unknown> {
  let launch: { port: number; token: string };
  try {
    launch = JSON.parse(await readFile(join(dataDir, STORE_LAUNCH_FILE), 'utf8'));
    if (!Number.isSafeInteger(launch.port) || launch.port < 1 || launch.port > 65_535 || typeof launch.token !== 'string') throw new Error();
  } catch {
    throw new Error('Kestrel is not running here.');
  }
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${launch.port}/api/factories/store-command`, {
      method: 'POST', headers: { authorization: `Bearer ${launch.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ input, writer }), signal: AbortSignal.timeout(60_000), redirect: 'error',
    });
  } catch {
    throw new Error('Kestrel is not running here or did not answer.');
  }
  const result = await response.json() as { error?: string };
  if (!response.ok) throw new Error(result.error ?? 'Kestrel refused the store operation.');
  return result;
}

export async function storeCli(args: readonly string[], context: { dataDir: string; node: boolean; env?: NodeJS.ProcessEnv; input?: AsyncIterable<string | Buffer> }): Promise<number> {
  try {
    if (args.length === 1 && ['--help', '-h'].includes(args[0]!)) { console.log(STORE_USAGE); return 0; }
    const env = context.env ?? process.env;
    const input = await request(args, env, context.input ?? stdin.setEncoding('utf8'));
    const run = env[COMMAND_INPUT_ENV.run];
    const stage = env[COMMAND_INPUT_ENV.stage];
    const writer = run && stage ? `Run ${run} command ${stage}` : 'Command';
    const result = context.node
      ? await askNode(nodeSocketPath(context.dataDir), 'store', undefined, undefined, { input, writer }).then((reply) => {
        if (!reply.ok) throw new Error(reply.reason);
        return reply.store;
      })
      : await desktop(context.dataDir, input, writer);
    console.log(JSON.stringify(result));
    const answer = result as { record?: unknown; deleted?: number; refused?: unknown[] };
    return answer.record === null || answer.deleted === 0 || (answer.refused?.length ?? 0) > 0 ? 1 : 0;
  } catch (error) {
    console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    return 2;
  }
}
