// A cut or a tag refused for the version itself, told apart from every other refusal (`VERSION_FIELD`): the same version
// would be refused again, so the dialog asks for another; after any other refusal the same one may be sent again.
import { Refused } from '@kestrel/agent-contract/core';
import { VERSION_FIELD } from '@kestrel/agent-contract/projects';
import { cutVersionProblem, isLineProblem, type CutLine, type CutRules } from '@kestrel/release-lines';

export const versionRefused = (reason: string): Refused => new Refused(reason, VERSION_FIELD);

/** Refuses a version that cannot be cut on the line, whose version is `current`. */
export function refuseCutVersion(version: string, current: string | null, line: CutLine, rules: CutRules): void {
  const problem = cutVersionProblem(version, current, line, rules);
  if (problem) throw isLineProblem(problem, current, line, rules) ? new Refused(problem) : versionRefused(problem);
}
