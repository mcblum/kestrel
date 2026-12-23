// `kestrel artifacts` (docs/designs/kestrel-artifacts.md, section 4): list, get, put and rm, from a command stage, a
// script or a terminal, over the same private channels as `kestrel store` (the node's socket; the app's loopback
// listener with its launch file). The bytes travel in the request and the answer, base64, never as a path the server
// would open, so a command reaches nothing through Kestrel it could not reach itself. Pure.
import { ARTIFACT_VERSION_MAX_BYTES, type ArtifactExpiryInput } from '@kestrel/agent-contract/artifacts';

export const ARTIFACTS_USAGE = 'kestrel artifacts <list [words] | get <name> [-o file] [--version n] | put <name> <file> [--description text] [--expires <ISO date-time | date | 7d | 12h>] | rm <name>> [--scope project|factory|account] [--project name] [--factory name] [--json]';

export const ARTIFACT_OPS = ['list', 'get', 'put', 'rm'] as const;
export type ArtifactOp = (typeof ARTIFACT_OPS)[number];

/** One request, as the server takes it. */
export interface ArtifactCommand {
  op: ArtifactOp;
  name?: string;
  /** `project`, `factory`, `account`, or a factory's name. */
  scope?: string;
  /** A project by its name, outside a command stage. */
  project?: string;
  /** A factory by its name, outside a command stage. */
  factory?: string;
  version?: string;
  words?: string;
  description?: string;
  /** `put`: when it expires: an ISO 8601 date-time with a zone, a date (the end of that day), or `7d` / `12h` from now. */
  expires?: string;
  /** `put`: the file's bytes, base64. */
  bytes?: string;
}

/** What the server is sent: the request and, inside a command stage, the token that says which run and stage it is. */
export interface ArtifactCommandRequest {
  input: ArtifactCommand;
  token?: string;
}

/** The largest request: one version's bytes as base64, and room for the rest. */
export const ARTIFACT_COMMAND_MAX_BYTES = Math.ceil(ARTIFACT_VERSION_MAX_BYTES / 3) * 4 + 64 * 1024;

const TEXT_MAX = 400;
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= TEXT_MAX;

/** A request from the wire, checked for shape; null when it is not one. What each field may say is the server's to check. */
export function asArtifactCommand(raw: unknown): ArtifactCommandRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const { input, token } = raw as { input?: unknown; token?: unknown };
  if (!input || typeof input !== 'object' || (token !== undefined && !text(token))) return null;
  const i = input as Record<string, unknown>;
  if (!ARTIFACT_OPS.includes(i.op as ArtifactOp)) return null;
  for (const key of ['name', 'scope', 'project', 'factory', 'version', 'words', 'description', 'expires'] as const) if (i[key] !== undefined && !text(i[key])) return null;
  if (i.bytes !== undefined && (typeof i.bytes !== 'string' || i.bytes.length > ARTIFACT_COMMAND_MAX_BYTES)) return null;
  if ((i.op === 'get' || i.op === 'put' || i.op === 'rm') && typeof i.name !== 'string') return null;
  if (i.op === 'put' && typeof i.bytes !== 'string') return null;
  const command: ArtifactCommand = { op: i.op as ArtifactOp };
  for (const key of ['name', 'scope', 'project', 'factory', 'version', 'words', 'description', 'expires', 'bytes'] as const) if (typeof i[key] === 'string') command[key] = i[key] as string;
  return { input: command, ...(typeof token === 'string' && token ? { token } : {}) };
}

/** `--expires` as the tool's arguments: `7d` and `12h` are from now, anything else is `expires_at`. */
export function commandExpiry(raw: string | undefined): ArtifactExpiryInput {
  const given = raw?.trim();
  if (!given) return {};
  const relative = /^(\d+(?:\.\d+)?)\s*([dh])$/i.exec(given);
  if (!relative) return { expires_at: given };
  return relative[2]!.toLowerCase() === 'd' ? { expires_in_days: Number(relative[1]) } : { expires_in_hours: Number(relative[1]) };
}

/** An answer. `missing`: what was asked for is not there (exit 1). */
export type ArtifactCommandAnswer =
  | { artifacts: { name: string; scope: string; kind: string | null; current: number | null; versions: number; mayBeRun?: true; notHere?: true; expires?: string }[] }
  | { name: string; version: number; kind: string; bytes: string }
  | { saved: { name: string; version: number; scope: string; created: boolean; pending: boolean }; text: string }
  | { removed: string; text: string }
  | { missing: string };

/** The refusal for a token that names no command running now (it exited, or never was one). */
export const COMMAND_ENDED = 'The command stage this was run from has ended, so it can no longer save or remove artifacts as that run.';
