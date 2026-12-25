// HTTP route for Settings → Workflow → Load-based routing. Shaped like project-edits/api.ts.
//
//   GET   /api/load-routing                  200 { on }
//   PATCH /api/load-routing  { on: boolean } 200 { on } | 400 { error }
import type { LoadRouting } from './service.ts';

type ReadBody = () => Promise<Record<string, unknown>>;

export async function loadRoutingRoute(parts: readonly string[], method: string, readBody: ReadBody, routing: Pick<LoadRouting, 'prefs' | 'set'>): Promise<{ status: number; body: unknown } | null> {
  if (parts[1] !== 'load-routing' || parts.length !== 2) return null;
  if (method === 'GET') return { status: 200, body: await routing.prefs() };
  if (method !== 'PATCH') return null;
  const body = await readBody();
  if (typeof body.on !== 'boolean') return { status: 400, body: { error: 'on must be true or false.' } };
  return { status: 200, body: await routing.set(body.on) };
}
