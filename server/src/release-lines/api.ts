// HTTP routes for release lines (release-lines-plan.md, section B; design/release-lines/README.md, "Integration after
// review"). The settings are the account's and are read and written here, on any computer. Everything that reads or
// changes the project's repository goes through the funnel (held-ops.ts) to the computer that holds its checkout.
//
//   GET    /api/release-lines/config?project=<id>          200 { config: ReleaseLineConfig | null, problem: string | null }
//   PUT    /api/release-lines/config  { projectId, config } 200 { config }            | 400 { error }
//   DELETE /api/release-lines/config?project=<id>          200 { config: null }
//   GET    /api/release-lines/views?project=<id>           200 { lines: ReleaseLineView[] } | 400 { error } | 504 { error, unknown: true }
//   GET    /api/release-lines/activity?project=<id>        200 ReleaseActivity { backports, cuts }  | 400 | 504
//   POST   /api/release-lines/backport   BackportRequest    200 BackportStarted        | 400 | 504
//   POST   /api/release-lines/cut        CutRequest         200 CutStarted             | 400 | 504
//   POST   /api/release-lines/start-line LineStartRequest   200 LineStarted            | 400 | 504
//   POST   /api/release-lines/tag        TagPushRequest     200 TagPushed              | 400 | 504
//   POST   /api/release-lines/check      SourceCheckRequest 200 SourceCheck            | 400 | 504
//   POST   /api/release-lines/setup      SetupStartRequest  200 ReleaseSetup           | 400 | 504
//   GET    /api/release-lines/setup?project=<id>&id=<id>    200 ReleaseSetup           | 400 | 504
//   POST   /api/release-lines/setup/cancel { projectId, id } 200 ReleaseSetup          | 400 | 504
//   POST   /api/release-lines/targets { sessionId, workflowId, lines } 200 { targets: BackportTargets | null } | 400 | 504
//
// A 400 names the `field` it is about when it is about one (`version`: choose another; anything else may be sent again).
// A 504 is a holder that did not answer in time, or broke half-way: unknown, never a refusal. A backport asked again answers the same one.
import { Refused } from '@kestrel/agent-contract/core';
import { checkBackportStart, checkCutStart, checkLineStart, checkSetupRef, checkSetupStart, checkSourceCheck, checkTagPush, readTargetLines } from '@kestrel/agent-contract/projects';
import { HeldFailed, NotAnswered } from '@kestrel/held';
import type { releaseOps } from './held-ops.ts';
import type { ReleaseLineSettings } from './config-store.ts';

export type ReleaseLinesAnswer = { status: number; body: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

export interface ReleaseLinesRouteDeps {
  settings: ReleaseLineSettings;
  ops: ReturnType<typeof releaseOps>;
}

const bad = ({ message, field }: Refused): ReleaseLinesAnswer => ({ status: 400, body: { error: message, ...(field ? { field } : {}) } });

function projectParam(params: URLSearchParams): string {
  const project = params.get('project');
  if (!project) throw new Refused('Choose a project (project=<id>).');
  return project;
}

async function answer(work: () => Promise<unknown>): Promise<ReleaseLinesAnswer> {
  try {
    return { status: 200, body: await work() };
  } catch (error) {
    if (error instanceof NotAnswered || error instanceof HeldFailed) return { status: 504, body: { error: error.message, unknown: true } };
    if (error instanceof Refused) return bad(error);
    throw error;
  }
}

const valueOf = <T>(read: { ok: true; value: T } | { ok: false; reason: string }): T => {
  if (!read.ok) throw new Refused(read.reason);
  return read.value;
};

export async function releaseLinesRoute(parts: readonly string[], method: string, params: URLSearchParams, readBody: ReadBody, deps: ReleaseLinesRouteDeps): Promise<ReleaseLinesAnswer | null> {
  if (parts[1] !== 'release-lines') return null;
  if (parts.length === 4 && parts[2] === 'setup' && parts[3] === 'cancel' && method === 'POST') return answer(async () => deps.ops.setupCancel(valueOf(checkSetupRef(await readBody()))));
  if (parts.length !== 3) return null;
  const what = parts[2];
  if (what === 'config') {
    if (method === 'GET') return answer(async () => deps.settings.look(projectParam(params)));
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
  if (what === 'setup' && method === 'GET') return answer(async () => deps.ops.setupRead(valueOf(checkSetupRef({ projectId: projectParam(params), id: params.get('id') }))));
  if (method !== 'POST') return null;
  if (what === 'backport') return answer(async () => deps.ops.backport(valueOf(checkBackportStart(await readBody()))));
  if (what === 'cut') return answer(async () => deps.ops.cut(valueOf(checkCutStart(await readBody()))));
  if (what === 'tag') return answer(async () => deps.ops.tag(valueOf(checkTagPush(await readBody()))));
  if (what === 'check') return answer(async () => deps.ops.check(valueOf(checkSourceCheck(await readBody()))));
  if (what === 'setup') return answer(async () => deps.ops.setupStart(valueOf(checkSetupStart(await readBody()))));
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
