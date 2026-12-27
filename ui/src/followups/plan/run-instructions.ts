// The user's default instructions for a run, as this window holds them (GET and PUT /api/run-instructions, one setting of
// the account). What a run goes by is on its plan and does not change with them.
import { ready, type Sourced } from '@kestrel/agent-contract/core';
import { useResource } from '../../data/resources.ts';
import { act, call, putResource } from '../../store.ts';

export const RUN_INSTRUCTIONS_PATH = '/api/run-instructions';

export interface RunDefaults {
  /** The user's own; null while the built-in text is used. */
  text: string | null;
  builtIn: string;
}

const asDefaults = (raw: unknown): Sourced<RunDefaults> => ready(raw as RunDefaults);
export const useRunDefaults = (): Sourced<RunDefaults> => useResource(RUN_INSTRUCTIONS_PATH, asDefaults).value;

/** `text` null: Kestrel's own again. True when it was stored; a refusal is reported. */
export async function saveRunDefaults(text: string | null): Promise<boolean> {
  const saved = await act(() => call<RunDefaults>(RUN_INSTRUCTIONS_PATH, { method: 'PUT', body: JSON.stringify({ text }) }));
  if (saved) putResource(RUN_INSTRUCTIONS_PATH, ready(saved));
  return saved !== undefined;
}
