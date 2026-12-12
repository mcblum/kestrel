// HTTP route for the cleanup policies (shared/cleanup-policy.ts). The UI's only; no Kestrel tool
// reaches it.
//
//   GET /api/cleanup-policy                                          200 { policies: PolicyByScope, auto: AutoRemoval }
//   PUT /api/cleanup-policy  { scope, policy: CleanupPolicy | null } 200 { policies } | 400 { error }
//   PUT /api/cleanup-policy/auto  { kind?: 'node' | 'desktop', on?, idleDays? }  200 { auto } | 400 { error }
//
// The automatic removal of safe worktrees (worker-nodes.md 17.2): one switch per kind of computer, and the idle days,
// all the account's (shared/account-cleanup.ts).
// `scope` is "*" for every project, or a project's id; `policy: null` returns a project to the app-wide one.
import { idleDaysProblem } from '../shared/account-cleanup.ts';
import { GLOBAL_POLICY, policyProblem, sanitizePolicy } from '../shared/cleanup-policy.ts';
import type { Workspace } from '../workspace.ts';
import type { CleanupPrefs } from './prefs.ts';

export type CleanupAnswer = { status: number; body: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

const bad = (error: string): CleanupAnswer => ({ status: 400, body: { error } });

async function autoRoute(method: string, readBody: ReadBody, prefs: CleanupPrefs): Promise<CleanupAnswer | null> {
  if (method !== 'PUT') return null;
  const body = await readBody();
  if (body.kind !== undefined && body.kind !== 'node' && body.kind !== 'desktop') return bad('Send kind as "node" or "desktop".');
  if (body.kind !== undefined && typeof body.on !== 'boolean') return bad('Send on as true or false.');
  if (body.idleDays !== undefined) {
    const problem = idleDaysProblem(body.idleDays);
    if (problem) return bad(problem);
  }
  if (body.kind === undefined && body.idleDays === undefined) return bad('Send a kind and on, or idleDays.');
  const kind = body.kind === 'node' ? 'node' : body.kind === 'desktop' ? 'app' : undefined;
  return { status: 200, body: { auto: await prefs.setAuto({ ...(kind ? { kind, on: body.on as boolean } : {}), ...(typeof body.idleDays === 'number' ? { idleDays: body.idleDays } : {}) }) } };
}

export async function cleanupPolicyRoute(parts: readonly string[], method: string, readBody: ReadBody, workspace: Pick<Workspace, 'state'>, prefs: CleanupPrefs): Promise<CleanupAnswer | null> {
  if (parts[1] !== 'cleanup-policy') return null;
  if (parts.length === 3 && parts[2] === 'auto') return autoRoute(method, readBody, prefs);
  if (parts.length !== 2) return null;
  if (method === 'GET') return { status: 200, body: { policies: await prefs.all(), auto: await prefs.auto() } };
  if (method !== 'PUT') return null;
  const body = await readBody();
  const scope = typeof body.scope === 'string' ? body.scope : '';
  if (scope !== GLOBAL_POLICY && !(await workspace.state()).projects.some((p) => p.id === scope)) return bad('No such project.');
  if (body.policy === null) return scope === GLOBAL_POLICY ? bad('The app-wide policy cannot be removed; turn its switches off instead.') : { status: 200, body: { policies: await prefs.set(scope, null) } };
  const problem = policyProblem(body.policy);
  if (problem) return bad(problem);
  return { status: 200, body: { policies: await prefs.set(scope, sanitizePolicy(body.policy)) } };
}
