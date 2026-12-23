// `kestrel artifacts` in a terminal or a command stage (docs/designs/kestrel-artifacts.md, section 4), as `kestrel store`
// is (factories/store-cli.ts): it asks the running Kestrel over the node's socket or the app's loopback listener and never
// opens the store itself. Exits 0, 1 for something missing, 2 for a refusal. The bytes travel in the request and answer.
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { askNode } from '../node-control/client.ts';
import { nodeSocketPath } from '../node-control/socket-path.ts';
import { STORE_LAUNCH_FILE } from '../factories/store-cli.ts';
import { ARTIFACT_VERSION_MAX_BYTES, ARTIFACT_WORDS } from '@kestrel/agent-contract/artifacts';
import { ARTIFACTS_USAGE, type ArtifactCommand, type ArtifactCommandAnswer, type ArtifactCommandRequest } from '../shared/artifact-command.ts';
import { COMMAND_INPUT_ENV } from '@kestrel/agent-contract/workflows';

class Usage extends Error {}

interface Parsed {
  input: ArtifactCommand;
  /** `get`: where to write; absent: standard output. `put`: the file to read. */
  file?: string;
  json: boolean;
}

/** The words after `kestrel artifacts`, as a request. */
export function parseArtifactArgs(args: readonly string[]): Parsed {
  const [op, ...rest] = args;
  if (op !== 'list' && op !== 'get' && op !== 'put' && op !== 'rm') throw new Usage(ARTIFACTS_USAGE);
  const positional: string[] = [];
  const input: ArtifactCommand = { op };
  let json = false;
  let out: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (word === '--json') { json = true; continue; }
    if (!word.startsWith('-') || word === '-') { positional.push(word); continue; }
    const value = rest[++i];
    if (value === undefined) throw new Usage(`Give a value after ${word}.`);
    switch (word) {
      case '--scope': input.scope = value; break;
      case '--project': input.project = value; break;
      case '--factory': input.factory = value; break;
      case '--version': input.version = value; break;
      case '--description': input.description = value; break;
      case '--expires': input.expires = value; break;
      case '-o': case '--output': out = value; break;
      default: throw new Usage(`Unknown option ${word}.\n${ARTIFACTS_USAGE}`);
    }
  }
  if (op === 'list') {
    if (positional.length) input.words = positional.join(' ');
    return { input, json };
  }
  const [name, file, ...extra] = positional;
  if (!name || extra.length || (op === 'put' ? !file : file !== undefined)) throw new Usage(ARTIFACTS_USAGE);
  input.name = name;
  if (op === 'put') return { input, file, json };
  return { input, ...(op === 'get' && out ? { file: out } : {}), json };
}

async function desktop(dataDir: string, request: ArtifactCommandRequest): Promise<ArtifactCommandAnswer> {
  let launch: { port: number; token: string };
  try {
    launch = JSON.parse(await readFile(join(dataDir, STORE_LAUNCH_FILE), 'utf8'));
    if (!Number.isSafeInteger(launch.port) || launch.port < 1 || launch.port > 65_535 || typeof launch.token !== 'string') throw new Error();
  } catch {
    throw new Error('Kestrel is not running here.');
  }
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${launch.port}/api/artifacts/command`, {
      method: 'POST', headers: { authorization: `Bearer ${launch.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(request), signal: AbortSignal.timeout(300_000), redirect: 'error',
    });
  } catch {
    throw new Error('Kestrel is not running here or did not answer.');
  }
  const result = await response.json() as ArtifactCommandAnswer & { error?: string };
  if (!response.ok) throw new Error(result.error ?? 'Kestrel refused the artifacts request.');
  return result;
}

export interface ArtifactCliContext {
  dataDir: string;
  node: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Standard output for `get` without -o: the bytes as they are. */
  write?: (bytes: Buffer) => void;
  /** The channel, for a test: the node's socket or the app's listener otherwise. */
  ask?: (request: ArtifactCommandRequest) => Promise<ArtifactCommandAnswer>;
}

export async function artifactsCli(args: readonly string[], context: ArtifactCliContext): Promise<number> {
  const out = context.out ?? ((text: string) => console.log(text));
  const err = context.err ?? ((text: string) => console.error(text));
  try {
    if (args.length === 0 || (args.length === 1 && ['--help', '-h', 'help'].includes(args[0]!))) { out(ARTIFACTS_USAGE); return args.length === 0 ? 2 : 0; }
    const env = context.env ?? process.env;
    const parsed = parseArtifactArgs(args);
    const cwd = context.cwd ?? process.cwd();
    if (parsed.input.op === 'put') {
      const path = resolve(cwd, parsed.file!);
      const found = await stat(path).catch(() => null);
      if (!found?.isFile()) throw new Error(ARTIFACT_WORDS.notAFile(parsed.file!));
      if (found.size > ARTIFACT_VERSION_MAX_BYTES) throw new Error(ARTIFACT_WORDS.tooLarge(found.size));
      parsed.input.bytes = (await readFile(path)).toString('base64');
    }
    const token = env[COMMAND_INPUT_ENV.commandToken];
    const request: ArtifactCommandRequest = { input: parsed.input, ...(token ? { token } : {}) };
    const answer = context.ask ? await context.ask(request) : context.node
      ? await askNode(nodeSocketPath(context.dataDir), 'artifacts', undefined, undefined, request).then((reply) => {
        if (!reply.ok) throw new Error(reply.reason);
        return reply.artifacts as ArtifactCommandAnswer;
      })
      : await desktop(context.dataDir, request);
    if ('missing' in answer) {
      err(parsed.json ? JSON.stringify({ missing: answer.missing }) : answer.missing);
      return 1;
    }
    if ('artifacts' in answer) {
      if (parsed.json) out(JSON.stringify(answer));
      else if (!answer.artifacts.length) out('No artifacts.');
      else for (const a of answer.artifacts) out([a.name, a.scope, a.kind ?? '', a.current ? `version ${a.current}` : '', a.mayBeRun ? 'may be run' : '', a.notHere ? 'not on this computer' : '', a.expires ? `expires ${a.expires}` : ''].filter(Boolean).join('\t'));
      return 0;
    }
    if ('bytes' in answer) {
      const bytes = Buffer.from(answer.bytes, 'base64');
      if (parsed.file) {
        await writeFile(resolve(cwd, parsed.file), bytes);
        out(parsed.json ? JSON.stringify({ name: answer.name, version: answer.version, kind: answer.kind, file: resolve(cwd, parsed.file), size: bytes.length }) : `Wrote version ${answer.version} of ${answer.name} to ${parsed.file}.`);
      } else (context.write ?? ((b: Buffer) => process.stdout.write(b)))(bytes);
      return 0;
    }
    out(parsed.json ? JSON.stringify(answer) : answer.text);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    err(parseJsonFlag(args) ? JSON.stringify({ error: message }) : message);
    return 2;
  }
}

const parseJsonFlag = (args: readonly string[]): boolean => args.includes('--json');
