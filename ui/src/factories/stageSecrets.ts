// A command stage's Vault secrets as the stage editor holds them (design/workflow-editor, "Vault secrets in a command
// stage"): rows of environment variable and Vault secret key, in the order the author made them. While every row is
// complete and its name is one the parser takes, the stage carries them as the definition's `secrets` record (and none
// when there are no rows). While one is not (a name left empty, a reserved name, the same name twice, no key chosen),
// the draft keeps the rows themselves in `secrets`, so nothing the author typed is lost, closing the editor and reloading
// keep them, and the parser refuses the draft at `secrets` until they are fixed. Names are checked by the parser's own
// rule (`envNameProblem`); a key is never a value and no value is ever read here.
import { COMMAND_SECRETS_MAX, envNameProblem, vaultKeyProblem } from '@kestrel/agent-contract/shared/command-secrets';
import type { WorkflowStage } from '@kestrel/agent-contract/shared/workflow';
import type { VaultItem } from '@kestrel/agent-contract/shared/vault';
import type { Sourced } from '@kestrel/agent-contract/shared/sourced';
import type { Choice } from './WorkflowFields.tsx';

export { COMMAND_SECRETS_MAX };
export type SecretRow = readonly [env: string, key: string];
/** What the editor reads of the Vault inventory: each secret's key and display name, never a value. */
export type VaultKeys = Sourced<{ items: readonly Pick<VaultItem, 'name' | 'displayName'>[] }>;
export interface SecretIssue { control: 'env' | 'key'; problem: string }

/** The save bar's line while a row cannot be saved. */
export const SECRETS_CHECK = 'Check Vault secrets before saving.';
export const SECRETS_FULL = `This stage has the maximum of ${COMMAND_SECRETS_MAX} secrets.`;
export const NO_ENV = 'Enter an environment variable name.';
export const NO_KEY = 'Choose a Vault secret key.';
export const SAME_ENV = 'This variable already has a secret. Choose another name.';

/** The stage's rows: the record's entries, or the rows a draft kept while one was unfinished. */
export function secretRowsOf(stage: WorkflowStage): SecretRow[] {
  const held = stage.secrets as unknown;
  if (Array.isArray(held)) return held.map((row): SecretRow => [String(row?.[0] ?? ''), String(row?.[1] ?? '')]);
  return Object.entries(stage.secrets ?? {});
}

/** What is wrong with each row, by the parser's rule for names; the later of two rows with one name is the one marked. */
export function secretIssuesOf(rows: readonly SecretRow[]): (SecretIssue | undefined)[] {
  return rows.map(([env, key], index): SecretIssue | undefined => {
    if (!env) return { control: 'env', problem: NO_ENV };
    const problem = envNameProblem(env);
    if (problem) return { control: 'env', problem };
    if (rows.slice(0, index).some(([other]) => other === env)) return { control: 'env', problem: SAME_ENV };
    if (!key) return { control: 'key', problem: NO_KEY };
    const keyProblem = vaultKeyProblem(key);
    if (keyProblem) return { control: 'key', problem: keyProblem };
    return undefined;
  });
}

/** The stage with these rows: a record when every row is complete, the rows themselves while one is not, none when empty. */
export function withSecretRows(stage: WorkflowStage, rows: readonly SecretRow[]): WorkflowStage {
  const { secrets: _old, ...rest } = stage;
  if (rows.length === 0) return rest;
  if (secretIssuesOf(rows).some(Boolean)) return { ...rest, secrets: rows.map(([env, key]) => [env, key]) as unknown as Record<string, string> };
  return { ...rest, secrets: Object.fromEntries(rows) };
}

/** True when a refusal's path (from the stage, `secrets…`) is about the stage's Vault secrets. */
export const isSecretsPath = (path: string | undefined): boolean => !!path && /^secrets(\.|$)/.test(path);

/**
 * The Vault secret keys a row may choose: the account's secrets by key (their display name beside it when it differs),
 * and the row's own key when the Vault no longer has it, marked missing, or as it is while the Vault cannot be read. A key
 * the parser refuses (one that looks like a credential) is marked as one a workflow cannot use.
 */
export function secretKeyChoices(inventory: VaultKeys, own: string): Choice[] {
  const items = inventory.state === 'ready' ? inventory.value.items : [];
  const names = [...new Map(items.map(item => [item.name, item])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const label = (item: (typeof names)[number]): string => {
    const shown = item.displayName && item.displayName !== item.name ? `${item.name} · ${item.displayName}` : item.name;
    // Offered, so the author sees it, but marked: choosing it names the reason beside the row (`secretIssuesOf`).
    return vaultKeyProblem(item.name) ? `${shown} · cannot be used in a workflow` : shown;
  };
  const choices: Choice[] = [['', 'Choose…'], ...names.map((item): Choice => [item.name, label(item)])];
  if (own && !names.some(item => item.name === own)) choices.push([own, inventory.state === 'ready' ? `${own} · missing from Vault` : own]);
  return choices;
}
