// Factories behind a switch (Matt, 2026-12-12: "please add to settings an "Experimental" pane and have the first item be
// "enable factories" so that I can push a new version, try this, but not have it on by default"; Factories design,
// section 15, "Factories behind a switch"). The switch is the account's, a field of the agents' book read by one function
// (`factoriesOn` in shared/account-agents.ts); this module words what it does: which of Kestrel's tools are Factories',
// the refusal a call or a page gets while it is off, and the refusal of switching it off while runs are under way.
// Pure and browser-safe.

/**
 * Kestrel's tools that belong to Factories: not offered to an agent, not in its standing instruction, and refused with
 * `FACTORIES_OFF` while the switch is off. Everything else (the pull request workflow's card included) works as before.
 */
export const FACTORY_TOOLS = [
  'stage_report',
  'workflow_list',
  'workflow_read',
  'workflow_propose',
  'workflow_start',
  'factory_list',
  'factory_read',
  'factory_propose',
  'factory_draft',
  'foreman_route',
  'factory_request',
  'store_list',
  'store_get',
  'store_put',
  'store_delete',
  'run_note',
  'ticket_list',
] as const;

export const isFactoryTool = (name: string): boolean => (FACTORY_TOOLS as readonly string[]).includes(name);

/** The tools left out of a session while Factories is off; none while it is on. */
export const toolsOffWhen = (on: boolean): readonly string[] => (on ? [] : FACTORY_TOOLS);

/** Where it is turned on, said once. */
export const FACTORIES_SETTING = 'Settings → Experimental → Enable factories';

/** What a tool call, a route or a page gets while Factories is off. */
export const FACTORIES_OFF = `Factories is off on this account. Turn it on in ${FACTORIES_SETTING}.`;

/** The switch's own words on its settings page. */
export const FACTORIES_SWITCH_LABEL = 'Enable factories';
export const FACTORIES_SWITCH_ABOUT =
  'Adds Factories: workflows that take work through stages, agents that fill roles, a foreman that routes what comes in, and their pages and tools. It is still being tried; switching it off again hides it and keeps everything made, for when it is switched back on.';

/**
 * Why Factories may not be switched off now: runs of the account's workflows still under way, named (at most a few);
 * null when nothing runs. The pull request workflow's runs are not counted: they run with the switch off too.
 */
export function switchOffRefusal(running: readonly { workflowName: string; title?: string | null }[]): string | null {
  if (running.length === 0) return null;
  const named = running.slice(0, 3).map((r) => `"${r.title || r.workflowName}"`);
  const more = running.length > named.length ? ` and ${running.length - named.length} more` : '';
  return `Factories cannot be switched off while ${running.length === 1 ? 'a run is' : `${running.length} runs are`} under way: ${named.join(', ')}${more}. Stop ${running.length === 1 ? 'it' : 'them'} or let ${running.length === 1 ? 'it' : 'them'} finish first; nothing is deleted when it is off.`;
}

/** The runs that keep the switch on: a run of the account's workflows not yet stopped or ended (the built-in ones not counted). */
export const runsKeepingItOn = <R extends { state: string; workflow: { id: string } }>(runs: readonly R[], isBuiltIn: (id: string) => boolean): R[] =>
  runs.filter((r) => (r.state === 'running' || r.state === 'waiting' || r.state === 'paused') && !isBuiltIn(r.workflow.id));
