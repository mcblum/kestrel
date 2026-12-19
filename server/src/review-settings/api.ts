// HTTP route for Settings → Code reviews (shared/review-settings.ts). The UI's only; no
// Kestrel tool reaches it, so no agent can let itself start reviews.
//
//   GET /api/review-settings                                   200 ReviewSettings
//   PUT /api/review-settings  { mode?, projects?, show?, sidebarLimit?, announce?, announceText?, signOff?, signOffText?, permission?, instructions?, afterApproval?, confirmed? } 200 ReviewSettings | 400 { error }
//
// `mode: "reply"` posts in the user's name, so it is stored only with `confirmed: true`: the
// warning was shown and agreed to.
//
// `projects` is "all" or a list of project ids; ids of projects that are not registered are dropped.
import { asReviewProjects, asSidebarLimit, isReviewPlace, REVIEW_MODES, REVIEW_PLACES, SIDEBAR_LIMIT, type ReviewMode, type ReviewSettings } from '@kestrel/agent-contract/shared/review-settings';
import { commentProblem, DEFAULT_ANNOUNCE_TEXT, DEFAULT_REVIEW_INSTRUCTIONS, DEFAULT_SIGN_OFF_TEXT, instructionsProblem } from '@kestrel/agent-contract/shared/review-settings';
import { isReviewPermission, REVIEW_PERMISSIONS } from '@kestrel/agent-contract/shared/review-requests';
import { AFTER_APPROVAL, isAfterApproval } from '@kestrel/agent-contract/shared/archive-approved';
import type { ReviewPrefs } from './prefs.ts';

export type ReviewSettingsAnswer = { status: number; body: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;
type ProjectsSource = { state(): Promise<{ projects: readonly { id: string }[] }> };

const bad = (error: string): ReviewSettingsAnswer => ({ status: 400, body: { error } });

export async function reviewSettingsRoute(parts: readonly string[], method: string, readBody: ReadBody, workspace: ProjectsSource, prefs: ReviewPrefs): Promise<ReviewSettingsAnswer | null> {
  if (parts[1] !== 'review-settings' || parts.length !== 2) return null;
  if (method === 'GET') return { status: 200, body: await prefs.current() };
  if (method !== 'PUT') return null;
  const body = await readBody();
  let change: Partial<ReviewSettings> = {};
  if (body.mode !== undefined) {
    if (!REVIEW_MODES.includes(body.mode as ReviewMode)) return bad(`mode must be one of: ${REVIEW_MODES.join(', ')}.`);
    if (body.mode === 'reply' && body.confirmed !== true) return bad('Posting reviews without showing them first has to be confirmed.');
    change = { ...change, mode: body.mode as ReviewMode };
  }
  if (body.projects !== undefined) {
    const projects = asReviewProjects(body.projects);
    if (!projects) return bad('projects must be "all" or a list of project ids.');
    const registered = new Set((await workspace.state()).projects.map((p) => p.id));
    change = { ...change, projects: projects === 'all' ? 'all' : projects.filter((id) => registered.has(id)) };
  }
  if (body.show !== undefined) {
    if (!isReviewPlace(body.show)) return bad(`show must be one of: ${REVIEW_PLACES.join(', ')}.`);
    change = { ...change, show: body.show };
  }
  if (body.sidebarLimit !== undefined) {
    const sidebarLimit = asSidebarLimit(body.sidebarLimit);
    if (sidebarLimit === null) return bad(`sidebarLimit must be a whole number from ${SIDEBAR_LIMIT.min} to ${SIDEBAR_LIMIT.max}.`);
    change = { ...change, sidebarLimit };
  }
  if (body.permission !== undefined) {
    if (!isReviewPermission(body.permission)) return bad(`permission must be one of: ${REVIEW_PERMISSIONS.join(', ')}.`);
    change = { ...change, permission: body.permission };
  }
  if (body.instructions !== undefined) {
    if (typeof body.instructions !== 'string') return bad('instructions must be text; empty for Kestrel\'s own.');
    const problem = instructionsProblem(body.instructions);
    if (problem) return bad(problem);
    // Kestrel's own wording, saved back unchanged, is not the user's: it stays the default, so a later default reaches them.
    change = { ...change, instructions: body.instructions.trim() === DEFAULT_REVIEW_INSTRUCTIONS ? '' : body.instructions.trim() };
  }
  if (body.announce !== undefined) {
    if (typeof body.announce !== 'boolean') return bad('announce must be true or false.');
    change = { ...change, announce: body.announce };
  }
  if (body.signOff !== undefined) {
    if (typeof body.signOff !== 'boolean') return bad('signOff must be true or false.');
    change = { ...change, signOff: body.signOff };
  }
  for (const [field, what, own] of [['announceText', 'The Reviewing comment', DEFAULT_ANNOUNCE_TEXT], ['signOffText', 'The sign-off comment', DEFAULT_SIGN_OFF_TEXT]] as const) {
    const text = body[field];
    if (text === undefined) continue;
    if (typeof text !== 'string') return bad(`${field} must be text; empty for Kestrel's own.`);
    const problem = commentProblem(text, what);
    if (problem) return bad(problem);
    // Kestrel's own wording, saved back unchanged, is not the user's: it stays the default.
    change = { ...change, [field]: text.trim() === own ? '' : text.trim() };
  }
  if (body.afterApproval !== undefined) {
    if (!isAfterApproval(body.afterApproval)) return bad(`afterApproval must be one of: ${AFTER_APPROVAL.join(', ')}.`);
    change = { ...change, afterApproval: body.afterApproval };
  }
  if (Object.keys(change).length === 0) return bad('Give a mode, a choice of projects, where they are shown, how many the sidebar lists, the mode reviews start in, the review instructions, whether a review is announced or signed off and in what words, or what is done after an approval.');
  return { status: 200, body: await prefs.set(change) };
}
