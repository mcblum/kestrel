// One computer's own secret put in Vault for every computer, asked of the computer that has it (share-value.ts does it
// there): by itself, and as a part of a Save (save.ts), which goes on only once this computer has read of it.
import { unknownThere, type ConnectOp, type McpVersionView } from '@kestrel/agent-contract/connect';
import { Refused } from '@kestrel/agent-contract/core';
import { NotAnswered } from '@kestrel/held';
import type { VaultSync } from '../kestrel-vault/sync.ts';
import type { McpServerStore } from './store.ts';

export interface TakeDeps {
  store: McpServerStore;
  vault(): Pick<VaultSync, 'create' | 'remove'> | null;
  perform(op: ConnectOp, args: Record<string, unknown>, at: string, timeoutMs?: number): Promise<unknown>;
}

/** The variable or header `key` of a server on one computer, and the name its secret gets in Vault. */
export interface Take { computer: string; key: string; as: string }

/** `late`: it did not answer in time, so whether it was done is not known. `syncing`: it has not read the server's last change, and did nothing. */
export type Taken = { state: 'shared'; vaultId: string; name: string } | { state: 'syncing' } | { state: 'late' };

/** Writing Vault and the list there takes no longer than this. */
const SHARE_WITHIN_MS = 20_000;
const ASK_AGAIN_MS = 500;

export async function askToShare({ store, vault, perform }: TakeDeps, ref: string, { computer, key, as }: Take): Promise<Taken> {
  const there = (await store.account()).computers.find((c) => c.id === computer)?.name ?? 'That computer';
  const server = await store.on(computer, ref);
  const asked = server && (await store.askable(computer)).find((s) => s.id === server.id);
  if (!asked) throw new Refused(`The server does not run on ${there}, so it has no value there to use.`);
  let answer: { state?: unknown; vaultId?: unknown; name?: unknown } | null;
  try {
    answer = (computer === store.me() ? await store.shareOwnValue(asked.id, asked.key, key, as, vault()) : await perform('mcp.value.share', { id: asked.id, key: asked.key, name: key, as }, computer, SHARE_WITHIN_MS)) as typeof answer;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (unknownThere('mcp.value.share', error.message)) throw new Refused(`${there} runs an older Kestrel. Update Kestrel there to use its value, or enter the secret again.`);
    if (error instanceof NotAnswered && error.late) return { state: 'late' };
    if (error instanceof NotAnswered) throw new Refused(`${there} is offline, so its value cannot be used now. Choose another computer's, or try again when it is connected.`);
    throw error;
  }
  return answer?.state === 'shared' && typeof answer.vaultId === 'string' && typeof answer.name === 'string' ? { state: 'shared', vaultId: answer.vaultId, name: answer.name } : { state: 'syncing' };
}

/** The Vault secret one variable or header of a server is bound to; null while it has none. */
export const boundTo = (version: McpVersionView, key: string): string | null => [...version.server.env, ...version.server.headers].find((v) => v.key === key)?.vaultId ?? null;

/**
 * One take as part of a Save: asks until that computer has read the server's last change, then waits until this computer
 * has read what was done. Answers the server as it then is, or refuses, saying what is known. `name`: null when only the
 * list tells that it was done.
 */
export async function takeForSave(deps: TakeDeps, ref: string, take: Take, there: string, withinMs: number): Promise<{ version: McpVersionView; vaultId: string; name: string }> {
  const until = Date.now() + withinMs;
  const wait = () => new Promise((resolve) => setTimeout(resolve, Math.min(ASK_AGAIN_MS, withinMs / 4)));
  let asked = await askToShare(deps, ref, take);
  while (asked.state === 'syncing') {
    if (Date.now() >= until) throw new Refused(`${there} has not read the last change of this server yet, so its value was not used. Try again in a moment.`);
    await wait();
    asked = await askToShare(deps, ref, take);
  }
  const answer = asked;
  const readUntil = Date.now() + withinMs;
  for (;;) {
    const version = (await deps.store.account()).servers.find((s) => s.id === ref || s.versions.some((v) => v.id === ref))?.versions[0];
    const vaultId = version ? boundTo(version, take.key) : null;
    if (version && vaultId !== null && (answer.state === 'late' || answer.vaultId === vaultId)) return { version, vaultId, name: answer.state === 'late' ? take.as : answer.name };
    if (Date.now() >= readUntil) {
      throw new Refused(answer.state === 'late'
        ? `${there} did not answer in time, so it is not known whether ${take.key} is in Vault as ${take.as}. Reload to see before you try again.`
        : `${there} put ${take.key} in Vault as ${answer.name}, but this computer has not read that yet. Reload in a moment, then save the rest.`);
    }
    await wait();
  }
}
