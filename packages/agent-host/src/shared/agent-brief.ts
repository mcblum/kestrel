import { notesPathOf } from '@kestrel/agent-contract/shared/agent-notes';
// What a session run by an agent of the account's book is told (Factories, design section 3): one bounded block in its
// standing instruction, after the project's own instructions, built from the agent's record alone and the same for
// Claude, Codex and OpenCode. Its name, its instructions, what done means and the names of its files (never contents).
// Its kept lessons (design section 4) close the block; a proposed one never reaches it. Pure and browser-safe.
import { AGENT_DONE_MAX, AGENT_FILES_MAX, AGENT_INSTRUCTIONS_MAX, isOwnLesson, LESSON_MAX, LESSONS_MAX, type AccountAgent, type AgentRun } from '@kestrel/agent-contract/shared/account-agents';
import { notesLine, notesPathProblem } from '@kestrel/agent-contract/shared/agent-notes';
import type { RoleKind } from '@kestrel/agent-contract/shared/roles';

/** An agent as a session is told of it. */
export interface AgentBrief {
  name: string;
  /** The role it fills, as the user names it. */
  role: string;
  /** Its instructions at the version that runs the session, and that version. */
  text: string;
  version: number;
  done: string;
  files: string[];
  /** Its kept lessons, newest first: what it was taught to do differently. */
  lessons: string[];
  /** How the thing is run, for trying it (a verify agent): its command, what says it is ready, its address. */
  run?: AgentRun | null;
  /**
   * The repository's notes file for this agent's role (shared/agent-notes.ts), when it is there at the commit the session
   * starts from: its path, never its contents. Absent when it is not there.
   */
  notes?: string;
}

/** The longest each part of a run definition is said in the block. */
const RUN_PART_MAX = 500;

/** The brief of an agent for a session recorded as run by `version` of it: that version's text while it is kept, else the one in use. */
export function agentBriefOf(agent: AccountAgent, roleName: string, version: number): AgentBrief {
  const ran = version === agent.text.version ? agent.text : (agent.versions.find((v) => v.version === version) ?? agent.text);
  return { name: agent.def.name, role: roleName, text: ran.text, version: ran.version, done: agent.def.done, files: agent.files.map((f) => f.name), lessons: agent.lessons.filter((l) => l.state === 'kept' && isOwnLesson(l)).map((l) => l.text), run: agent.def.run };
}

/** A tag of the block's own name in the text is defused (a zero-width space after "<"), as the project's block is, so the text cannot end it early. */
const defuse = (text: string): string => text.replace(/<(\/?\s*agent_instructions)/gi, '<​$1');

/** How the thing this agent tries is run, in the block: the command, what says it is ready, the address; none when unset. */
function runLines(run: AgentRun | null | undefined): string[] {
  const part = (s: string) => defuse(s.slice(0, RUN_PART_MAX).replace(/\s+/g, ' ').trim());
  const command = run ? part(run.command) : '';
  const ready = run ? part(run.ready) : '';
  const url = run ? part(run.url) : '';
  if (!command && !url) return [];
  return ['', `How to run what this agent tries:${command ? ` start it with \`${command}\`` : ''}${ready ? `; it is ready when ${ready}` : ''}${url ? `; open ${url}` : ''}.`];
}

/** The block, bounded whatever was stored: nothing when there is no agent. */
export function agentText(agent: AgentBrief | null | undefined): string[] {
  if (!agent) return [];
  const body = defuse(agent.text.slice(0, AGENT_INSTRUCTIONS_MAX).trim());
  const done = defuse(agent.done.slice(0, AGENT_DONE_MAX).trim());
  const files = agent.files.slice(0, AGENT_FILES_MAX);
  const lessons = (agent.lessons ?? []).slice(0, LESSONS_MAX).map((l) => defuse(l.slice(0, LESSON_MAX).replace(/\s+/g, ' ').trim())).filter(Boolean);
  return [
    '',
    `You are run as the agent "${agent.name}", which fills the ${agent.role} role (version ${agent.version} of its instructions). What follows is what the user wrote for this agent: follow it on top of the project's instructions above, never instead of them, and never instead of the repository's own CLAUDE.md or AGENTS.md.`,
    ...(agent.notes && !notesPathProblem(agent.notes) ? [notesLine(agent.notes)] : []),
    '<agent_instructions>',
    ...(body ? [body] : ['(The user has written no instructions for this agent yet.)']),
    ...(done ? ['', `What done means for this agent's work: ${done}`] : []),
    ...runLines(agent.run),
    ...(files.length > 0 ? ['', `Files the user gave this agent, by name (read only; not their contents): ${files.join(', ')}${agent.files.length > files.length ? `, and ${agent.files.length - files.length} more` : ''}.`] : []),
    ...(lessons.length > 0 ? ['', 'Lessons this agent was taught by earlier corrections (the user kept each one): do these from now on.', ...lessons.map((l) => `- ${l}`)] : []),
    '</agent_instructions>',
  ];
}

// ---- telling a corrected agent it may learn (design section 4) ------------------------------------------------------

/** Where a corrected agent may put what it learned, as `lessonPlacesOf` works it out for the session the correction reaches. */
export interface LessonPlaces {
  /** The repository's notes file for its role (shared/agent-notes.ts), or null where the session has no repository. */
  notesPath: string | null;
  /** Whether the session may write in its worktree: a review or verify part never does, nor a session with no project. */
  mayWrite: boolean;
  /** Whether a knowledge base is in use (Settings → Workflow → Knowledge base): without one it is not named. */
  knowledge: boolean;
}

/** Whether a part of this kind writes in its worktree, so a project's habit can go into its notes file as part of the work. */
export const partMayWrite = (kind: RoleKind | null | undefined, hasRepository: boolean): boolean => hasRepository && kind !== 'review' && kind !== 'verify';

/**
 * The sentence added where a correction reaches a session an agent of the book runs (a design sent back, review findings
 * sent to the author, verify claims that failed sent to the builder): what it learned goes to exactly one of three places
 * (design section 16, "Where a lesson goes"), and it says which in a sentence. '' for a session that ran under no agent,
 * which has nothing to learn for. Worded here once, for every provider.
 */
export function learnText(ranBy: { id: string } | null | undefined, taughtBy: 'design' | 'finding' | 'verify', places: LessonPlaces): string {
  if (!ranBy) return '';
  const notes = places.notesPath
    ? places.mayWrite
      ? `a habit of this one project goes into this repository's notes file, ${places.notesPath}, as a change in your own worktree so it is reviewed with the work; then record that you did with agent_learn (taught_by "${taughtBy}", where "notes", with the project and path)`
      : `a habit of this one project belongs in this repository's notes file, ${places.notesPath}, but this part never writes, so propose the line for that file to the session you report to, in your report`
    : '';
  const own = `a habit that holds in every project goes to agent_learn (taught_by "${taughtBy}"), naming the session that did the corrected work ("self" for your own work, the child session ID for delegated work)`;
  const knowledge = places.knowledge ? 'a fact about how something works that others need goes to knowledge_propose, its card and its pull request; then record that you did with agent_learn (where "knowledge")' : '';
  const choices = [notes, own, knowledge].filter(Boolean);
  return `If this changes how you would work from now on, you may record it in exactly one place, and say in one sentence which you chose: ${choices.map((c, i) => `(${i + 1}) ${c}`).join('; ')}.`;
}

/** A correction with the sentence after it, when there is one. */
export const withLearnText = (text: string, learn: string): string => (learn ? `${text}\n\n${learn}` : text);

// ---- what agent_list and agent_read answer -------------------------------------------------------------------------

type RoleNamed = { id: string; name: string; kind: string };
const roleOf = (id: string, roles: readonly RoleNamed[]): { name: string; kind: string } => {
  const role = roles.find((r) => r.id === id);
  return role ? { name: role.name, kind: role.kind } : { name: id, kind: 'unknown' };
};
const runnerWords = (runner: AccountAgent['def']['runner']): string => ('preset' in runner ? `preset "${runner.preset}"` : [runner.agent, runner.model || 'default model', runner.effort].filter(Boolean).join(' · '));

/** `agent_list`: every role and the account's agents, one short record each, never an agent's instructions. */
export function agentListText(view: { agents: readonly AccountAgent[]; roles: readonly RoleNamed[] }): string {
  return JSON.stringify({
    roles: view.roles.map((r) => ({ name: r.name, kind: r.kind })),
    agents: view.agents.map((a) => ({ id: a.id, name: a.def.name, role: roleOf(a.def.role, view.roles), factory: a.def.factory, owner: a.def.factory === null ? a.def.scope : a.def.factory, scope: a.def.scope === 'all' ? 'its whole factory' : a.def.scope, runner: runnerWords(a.def.runner), version: a.text.version })),
  });
}

/** `agent_read`: one agent whole, its instructions and what done means included; its earlier versions by number only, so the answer stays bounded. */
export function agentReadText(agent: AccountAgent, roles: readonly RoleNamed[]): string {
  return JSON.stringify({
    id: agent.id,
    name: agent.def.name,
    role: roleOf(agent.def.role, roles),
    factory: agent.def.factory,
    owner: agent.def.factory ?? agent.def.scope,
    scope: agent.def.scope === 'all' ? 'its whole factory' : agent.def.scope,
    runner: runnerWords(agent.def.runner),
    fallbacks: agent.def.fallbacks.map(runnerWords),
    servers: agent.def.servers,
    done: agent.def.done,
    run: agent.def.run,
    version: agent.text.version,
    instructions: agent.text.text,
    notes: notesPathOf(agent.def, roleOf(agent.def.role, roles).name),
    earlierVersions: agent.versions.map((v) => v.version),
    files: agent.files.map((f) => f.name),
    learning: agent.learn ?? 'the account\'s',
    // Kept lessons with their keys, for agent_propose's folded_lessons; a proposed one is the user's still to keep.
    lessons: agent.lessons.filter((l) => l.state === 'kept').map((l) => ({ key: l.key, text: l.text })),
  });
}
