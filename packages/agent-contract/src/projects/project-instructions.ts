// A project's instructions (docs/designs/import.md, section 7): text the user writes for every session
// of the project, what it is and how to work in it. Pure and browser-safe: the limit, the check, and
// the part of the standing instruction it becomes. Stored through the persistence facade
// (`Persistence.projectInstructions`), kept by the workspace, edited on the project page's
// Instructions tab.

/** Longest a project's instructions can be (Matt, 2026-11-28), so the standing instruction stays bounded. */
export const PROJECT_INSTRUCTIONS_MAX = 8_000;

/** What is stored: the text and when it was last changed (an import's Undo and step 9 read the time). */
export interface ProjectInstructions {
  text: string;
  updatedAt: number;
}

/** What the Instructions tab is given (project-material/across.ts): the text shown and what to say about it. */
export interface InstructionsView {
  instructions: ProjectInstructions | null;
  /** Why it cannot be changed here: the project is held on another computer. Absent: the editor is offered. */
  readOnly?: string;
  /** Lines said under the editor: not sent because of a key, newer text elsewhere, where it was written. */
  notes?: string[];
}

/** Why `text` cannot be the instructions, or null when it can. */
export function instructionsProblem(text: unknown): string | null {
  if (typeof text !== 'string') return 'The instructions must be text.';
  if (text.length > PROJECT_INSTRUCTIONS_MAX) return `The instructions are ${text.length.toLocaleString('en-US')} characters; a project's can be at most ${PROJECT_INSTRUCTIONS_MAX.toLocaleString('en-US')}.`;
  return null;
}

/** "1,234 of 8,000 characters", for the editor's count. */
export const instructionsCount = (text: string): string => `${text.length.toLocaleString('en-US')} of ${PROJECT_INSTRUCTIONS_MAX.toLocaleString('en-US')} characters`;

/**
 * The standing instruction's part for them: under its own heading, marked as the user's words about the
 * project, and said not to replace the repository's own files. Nothing when there are none.
 */
export function instructionsText(project: string, text: string | null | undefined): string[] {
  // Never more than the limit, whatever was stored: the instruction stays bounded.
  // A tag of the block's own name in the text is defused (a zero-width space after "<"), so the text cannot end the block early.
  const body = (text ?? '').slice(0, PROJECT_INSTRUCTIONS_MAX).trim().replace(/<(\/?\s*project_instructions)/gi, '<\u200b$1');
  if (!body) return [];
  return [
    '',
    `Project instructions (${project}): what the user wrote, in their own words, for every session of this project. They come on top of the repository's own CLAUDE.md or AGENTS.md, never instead of them.`,
    '<project_instructions>',
    body,
    '</project_instructions>',
  ];
}
