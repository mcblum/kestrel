// Settings → Agent setup with a computer of the account picked (mcp-servers.md, "Any computer's servers"): that
// computer's MCP servers, through the funnel only (`mcp.list`, `mcp.save`, `mcp.remove`, `mcp.test`, asked of it by
// name; held-ops.ts carries them out there, this computer included).
//
//   GET    /api/connect/devices/<id>/mcp-servers               200 McpComputerList
//   POST   /api/connect/devices/<id>/mcp-servers               201 McpServerView   (add)
//   PUT    /api/connect/devices/<id>/mcp-servers/<name>        200 McpServerView   (change)
//   DELETE /api/connect/devices/<id>/mcp-servers/<name>        204, or 200 { valuesLeft, message } (values deleted later)
//   POST   /api/connect/devices/<id>/mcp-servers/<name>/test   200 ProbeResult
import { unknownThere, type ConnectOp } from '@kestrel/agent-contract/shared/connect-ops';
import { Refused } from '@kestrel/agent-contract/refused';
import { PROBE_TIMEOUT_MS } from './probe.ts';

/** A removal whose value cleanup failed: the server is gone, and its values are deleted on a later try. */
export const valuesLeftAnswer = (name: string, where: string) => ({ valuesLeft: true, message: `Removed ${name}. Its secret values could not be deleted from ${where} yet; Kestrel tries again the next time it changes or lists MCP servers there.` });

export type McpRouteAnswer = { status: number; body?: unknown };
type PerformAt = (op: ConnectOp, args: Record<string, unknown>, at: string, timeoutMs?: number) => Promise<unknown>;

/** A Test there runs as long as a Test here can, with time for the frames each way. */
export const REMOTE_TEST_TIMEOUT_MS = PROBE_TIMEOUT_MS + 15_000;

/** `parts`: the path split on '/', `['api', 'connect', 'devices', <id>, 'mcp-servers', ...]`. */
export async function computerMcpRoute(parts: readonly string[], method: string, readBody: () => Promise<Record<string, unknown>>, computer: (id: string) => { name: string; here: boolean } | null, perform: PerformAt): Promise<McpRouteAnswer | null> {
  if (parts[2] !== 'devices' || parts[4] !== 'mcp-servers' || parts.length < 5 || parts.length > 7) return null;
  const at = parts[3] as string;
  const device = computer(at);
  if (!device) return { status: 409, body: { error: 'That device is not a computer of your account.' } };
  try {
    if (parts.length === 5) {
      if (method === 'GET') return { status: 200, body: await perform('mcp.list', {}, at) };
      if (method === 'POST') return { status: 201, body: await perform('mcp.save', { name: null, server: await readBody() }, at) };
      return null;
    }
    const name = decodeURIComponent(parts[5] as string);
    if (parts.length === 6) {
      if (method === 'PUT') return { status: 200, body: await perform('mcp.save', { name, server: await readBody() }, at) };
      if (method === 'DELETE') {
        const answer = await perform('mcp.remove', { name }, at) as { valuesLeft?: boolean } | null;
        return answer?.valuesLeft ? { status: 200, body: valuesLeftAnswer(name, device.name) } : { status: 204 };
      }
      return null;
    }
    if (parts[6] === 'test' && method === 'POST') return { status: 200, body: await perform('mcp.test', { name }, at, REMOTE_TEST_TIMEOUT_MS) };
    return null;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    // A computer from before these operations refuses them as unknown: it is updated, not worked around.
    const older = !device.here && (['mcp.list', 'mcp.save', 'mcp.remove', 'mcp.test'] as const).some((op) => unknownThere(op, error.message));
    return { status: 409, body: { error: older ? `${device.name} runs a Kestrel from before its MCP servers could be changed from another computer. Update it to change them from here.` : error.message } };
  }
}
