import { SIDE_ASK_AGENTS } from '@kestrel/agent-host/agents/side-ask';

/** How long one model is given to write a followup checklist from a reply. */
export const FOLLOWUP_ASK_MS = 30_000;
/** How long making a followup may take, every model tried in turn: what a remote request for one waits (remote-actions.ts). */
export const FOLLOWUP_TIMEOUT_MS = SIDE_ASK_AGENTS.length * FOLLOWUP_ASK_MS + 15_000;
