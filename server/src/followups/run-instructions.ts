// The user's own default instructions for a followup's run: one setting of the account (settings/book.ts), '' while they
// have none, so the text built into Kestrel is used and a later Kestrel's better one reaches them. The UI's only: no
// agent changes how its own run goes.
//
//   GET /api/run-instructions                      200 { text, builtIn }
//   PUT /api/run-instructions  { text }            200 { text, builtIn } | 400 { error }   (null or blank: the built-in one again)
import { Refused } from '@kestrel/agent-contract/core';
import { DEFAULT_RUN_INSTRUCTIONS, runInstructionsText } from '@kestrel/factories';
import type { SettingStore } from '../suggestions/prefs.ts';

export const RUN_INSTRUCTIONS_KEY = 'run-instructions';

export interface RunInstructionsView {
  /** The user's own; null while the built-in text is used. */
  text: string | null;
  builtIn: string;
}

export async function usualRunInstructions(store: Pick<SettingStore, 'getSetting'>): Promise<string | null> {
  const raw = await store.getSetting(RUN_INSTRUCTIONS_KEY);
  try {
    // What another computer wrote is held to the same rules.
    return raw === null ? null : runInstructionsText(JSON.parse(raw)) || null;
  } catch {
    return null;
  }
}

const view = async (store: SettingStore): Promise<RunInstructionsView> => ({ text: await usualRunInstructions(store), builtIn: DEFAULT_RUN_INSTRUCTIONS });

export async function runInstructionsRoute(parts: readonly string[], method: string, readBody: () => Promise<Record<string, unknown>>, store: SettingStore): Promise<{ status: number; body: unknown } | null> {
  if (parts[1] !== 'run-instructions' || parts.length !== 2) return null;
  if (method === 'GET') return { status: 200, body: await view(store) };
  if (method !== 'PUT') return null;
  try {
    const { text } = await readBody();
    await store.putSetting(RUN_INSTRUCTIONS_KEY, JSON.stringify(text === null ? '' : runInstructionsText(text)));
    return { status: 200, body: await view(store) };
  } catch (error) {
    if (error instanceof Refused) return { status: 400, body: { error: error.message } };
    throw error;
  }
}
