// The orchestrator's tool on its own Scope of Work (shared/scope-of-work.ts): one tool with an action, defined once for
// every provider (kestrelMcpServer). Pure and browser-safe: the actions and the words the tool is described by.
export const SCOPE_ACTIONS = ['read', 'move', 'remove', 'out_of_scope'] as const;
export type ScopeAction = (typeof SCOPE_ACTIONS)[number];

export const SCOPE_TOOL_DESCRIPTION =
  'Your Scope of Work: the parts you delegated (handed back, working, waiting on the user) and the parts queued behind them, in order, with what was decided to be out of scope. The user sees it beside your conversation. A delegate task with a role for your own project that cannot start now (another part holds the writing turn in your worktree, or a design waits for the user\'s "Looks right") is queued here, not refused, and Kestrel starts it itself, in order, when that clears. action "read" (the default) returns it; "move" moves one queued part earlier (by -1) or later (by 1); "remove" drops queued parts (part or parts); "out_of_scope" sets the out-of-scope lines (lines, the whole list). Started parts are sessions: use their own tools.';
