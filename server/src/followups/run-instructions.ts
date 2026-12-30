// How a followup's run goes by default: the user's own instructions, '' while they have none, so the text built into
// Kestrel is used and a later Kestrel's better one reaches them, and the run settings they saved from a plan, which every
// new run starts with. Two settings of the account (settings/book.ts), each on its own: changing one never touches the
// other. The UI's only: no agent changes how its own run goes.
//
//   GET /api/run-instructions                      200 { text, builtIn, settings }
//   PUT /api/run-instructions  { text }            200 as GET | 400 { error }   (null or blank: the built-in one again)
//   PUT /api/run-instructions  { settings }        200 as GET | 400 { error }   (null: none saved)
import { Refused, type RunSettings } from '@kestrel/agent-contract/core';
import { DEFAULT_RUN_INSTRUCTIONS, policyOf, runInstructionsText } from '@kestrel/factories';
import type { SettingStore } from '../suggestions/prefs.ts';

export const RUN_INSTRUCTIONS_KEY = 'run-instructions';
export const RUN_SETTINGS_KEY = 'run-settings';

export interface RunInstructionsView {
  /** The user's own; null while the built-in text is used. */
  text: string | null;
  builtIn: string;
  /** The run settings new runs start with; null: none saved. */
  settings: RunSettings | null;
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

export async function usualRunSettings(store: Pick<SettingStore, 'getSetting'>): Promise<RunSettings | null> {
  const raw = await store.getSetting(RUN_SETTINGS_KEY);
  try {
    const value: unknown = raw === null ? null : JSON.parse(raw);
    return value === null ? null : policyOf(value);
  } catch {
    return null;
  }
}

const view = async (store: SettingStore): Promise<RunInstructionsView> => ({ text: await usualRunInstructions(store), builtIn: DEFAULT_RUN_INSTRUCTIONS, settings: await usualRunSettings(store) });

export async function runInstructionsRoute(parts: readonly string[], method: string, readBody: () => Promise<Record<string, unknown>>, store: SettingStore): Promise<{ status: number; body: unknown } | null> {
  if (parts[1] !== 'run-instructions' || parts.length !== 2) return null;
  if (method === 'GET') return { status: 200, body: await view(store) };
  if (method !== 'PUT') return null;
  try {
    const { text, settings } = await readBody();
    if (settings !== undefined) await store.putSetting(RUN_SETTINGS_KEY, JSON.stringify(settings === null ? null : policyOf(settings)));
    else await store.putSetting(RUN_INSTRUCTIONS_KEY, JSON.stringify(text === null ? '' : runInstructionsText(text)));
    return { status: 200, body: await view(store) };
  } catch (error) {
    if (error instanceof Refused) return { status: 400, body: { error: error.message } };
    throw error;
  }
}
