// HTTP routes for release lines (release-lines-plan.md, section B; design/release-lines/README.md, "Integration after
// review"). The settings are the account's and are read and written here, on any computer. Everything that reads or
// changes the project's repository goes through the funnel (held-ops.ts) to the computer that holds its checkout.
//
//   GET    /api/release-lines/config?project=<id>          200 { config: ReleaseLineConfig | null }
//   PUT    /api/release-lines/config  { projectId, config } 200 { config }            | 400 { error }
//   DELETE /api/release-lines/config?project=<id>          200 { config: null }
//   GET    /api/release-lines/views?project=<id>           200 { lines: ReleaseLineView[] } | 400 { error } | 504 { error, unknown: true }
//   GET    /api/release-lines/activity?project=<id>        200 ReleaseActivity { backports, cuts }  | 400 | 504
//   POST   /api/release-lines/backport   BackportRequest    200 BackportStarted        | 400 | 504
//   POST   /api/release-lines/cut        CutRequest         200 CutStarted             | 400 | 504
//   POST   /api/release-lines/start-line LineStartRequest   200 LineStarted            | 400 | 504
//   POST   /api/release-lines/targets { sessionId, workflowId, lines } 200 { targets: BackportTargets | null } | 400 | 504
//
// A 504 is a holder that did not answer in time: unknown, never a refusal. A backport asked again answers the same one.
import { Refused } from '@kestrel/agent-contract/core';
import { checkBackportStart, checkCutStart, checkLineStart, readTargetLines } from '@kestrel/agent-contract/projects';
import { NotAnswered } from '@kestrel/held';
import type { releaseOps } from './held-ops.ts';
import type { ReleaseLineSettings } from './config-store.ts';

export type ReleaseLinesAnswer = { status: number; body: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

export interface ReleaseLinesRouteDeps {
  settings: ReleaseLineSettings;
  ops: ReturnType<typeof releaseOps>;
}

const bad = (error: string): ReleaseLinesAnswer => ({ status: 400, body: { error } });

function projectParam(params: URLSearchParams): string {
  const project = params.get('project');
  if (!project) throw new Refused('Choose a project (project=<id>).');
  return project;
}

async function answer(work: () => Promise<unknown>): Promise<ReleaseLinesAnswer> {
  try {
    return { status: 200, body: await work() };
  } catch (error) {
    if (error instanceof NotAnswered) return { status: 504, body: { error: error.message, unknown: true } };
    if (error instanceof Refused) return bad(error.message);
    throw error;
  }
}

const valueOf = <T>(read: { ok: true; value: T } | { ok: false; reason: string }): T => {
  if (!read.ok) throw new Refused(read.reason);
  return read.value;
};

export async function releaseLinesRoute(parts: readonly string[], method: string, params: URLSearchParams, readBody: ReadBody, deps: ReleaseLinesRouteDeps): Promise<ReleaseLinesAnswer | null> {
  if (parts[1] !== 'release-lines' || parts.length !== 3) return null;
  const what = parts[2];
  if (what === 'config') {
    if (method === 'GET') return answer(async () => ({ config: await deps.settings.of(projectParam(params)) }));
    if (method === 'DELETE') return answer(async () => (await deps.settings.remove(projectParam(params)), { config: null }));
    if (method === 'PUT') {
      return answer(async () => {
        const body = await readBody();
        if (typeof body.projectId !== 'string' || !body.projectId) throw new Refused('Choose a project (projectId).');
        return { config: await deps.settings.set(body.projectId, body.config) };
      });
    }
    return null;
  }
  if (what === 'views' && method === 'GET') return answer(async () => ({ lines: await deps.ops.views(projectParam(params)) }));
  if (what === 'activity' && method === 'GET') return answer(async () => deps.ops.activity(projectParam(params)));
  if (method !== 'POST') return null;
  if (what === 'backport') return answer(async () => deps.ops.backport(valueOf(checkBackportStart(await readBody()))));
  if (what === 'cut') return answer(async () => deps.ops.cut(valueOf(checkCutStart(await readBody()))));
  if (what === 'targets') {
    return answer(async () => {
      const body = await readBody();
      if (typeof body.sessionId !== 'string' || typeof body.workflowId !== 'string') throw new Refused('Name the session and its workflow (sessionId, workflowId).');
      return deps.ops.targets(body.sessionId, body.workflowId, valueOf(readTargetLines(body.lines)));
    });
  }
  if (what === 'start-line') return answer(async () => deps.ops.startLine(valueOf(checkLineStart(await readBody()))));
  return null;
}
