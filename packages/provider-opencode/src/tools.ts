// OpenCode 2's tool calls and permission asks in OpenCode 1's names (opencode 2.5.1 against 1.14.25), so
// what reads them (tools.ts, decide.ts, map.ts) reads one vocabulary: `shell` is `bash`, `patch` is
// `apply_patch`, `subagent` is `task`, a file's `path` is `filePath`. Anything else passes through. Pure.

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export interface V1Call {
  tool: string;
  input: Obj;
}

export function v1Call(name: string, input: Obj): V1Call {
  switch (name) {
    case 'shell':
      return { tool: 'bash', input: { ...input, command: str(input.command) } };
    case 'edit':
      return { tool: 'edit', input: { ...input, filePath: str(input.path), oldString: str(input.oldString), newString: str(input.newString) } };
    case 'write':
      return { tool: 'write', input: { ...input, filePath: str(input.path), content: str(input.content) } };
    case 'read':
      return { tool: 'read', input: { ...input, filePath: str(input.path) } };
    case 'patch':
      return { tool: 'apply_patch', input };
    case 'subagent':
      return { tool: 'task', input: { ...input, subagent_type: str(input.agent) } };
    case 'skill':
      return { tool: 'skill', input: { ...input, name: str(input.id) } };
    default:
      return { tool: name, input };
  }
}

const PERMISSIONS: Readonly<Record<string, string>> = { shell: 'bash', subagent: 'task' };
/** OpenCode 2's permission action in OpenCode 1's name. */
export const v1Permission = (action: string): string => PERMISSIONS[action] ?? action;
