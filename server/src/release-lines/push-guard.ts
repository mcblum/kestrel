// The widened push guard (release-lines-plan.md, B.4 step 5). `baseBranchRefusal` (shared/request-actions.ts) compares a
// branch only with its request's base; with release lines on, Kestrel also never pushes any line branch, any branch the
// pattern matches, or the develop branch, whatever the request's base. Given to every path that pushes a branch to open
// a request (`publishPR`'s `refusePush`). A project without release lines is unchanged.
import { releaseBranchPushRefusal, type ReleaseLineConfig } from '@kestrel/agent-contract/projects';

export interface PushGuardDeps {
  /** The project's release-line settings; null when it has none. */
  config(projectId: string): Promise<ReleaseLineConfig | null>;
  /** The project's base branch from its Git defaults ('' for automatic). */
  baseBranch(projectId: string): Promise<string>;
  /** The host's default branch as the checkout at `cwd` knows it; null when it does not. */
  hostDefault(cwd: string): Promise<string | null>;
}

/** Why `branch` of `projectId`'s checkout at `cwd` must not be pushed; null when it may. */
export type PushGuard = (projectId: string | null, cwd: string, branch: string) => Promise<string | null>;

export function releasePushGuard(deps: PushGuardDeps): PushGuard {
  return async (projectId, cwd, branch) => {
    if (!projectId) return null;
    const config = await deps.config(projectId);
    if (!config?.enabled) return null;
    const develop = config.developBranch || (await deps.baseBranch(projectId)) || (await deps.hostDefault(cwd)) || '';
    return releaseBranchPushRefusal(config, develop, branch);
  };
}
