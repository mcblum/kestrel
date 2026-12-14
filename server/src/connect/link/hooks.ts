// The workflows' incoming hooks on Kestrel Connect, as this computer speaks to the service (Factories design, section 7;
// the routes as the service's session sent them on 2026-12-10, recorded in section 15). The desk only dials out:
//
//   PUT    /hooks/key { keyId, publicKey }       the account's hook key's public half (replaces the old one)
//   GET    /hooks                                 { key | null, hooks: [{ id, createdAt, updatedAt, waiting }] }
//   PUT    /hooks/:id { secretHash }              a hook made (201) or its secret replaced (200)
//   DELETE /hooks/:id                             the hook and its frames
//   GET    /hooks/changes?since=&limit=           { changes: [{ seq, hook, frame }], next, more }
//   GET    /hooks/:id/frames?after=&limit=        { frames: [{ id, hook, keyId, bytes, seq, receivedAt, expiresAt }], next, more }
//   GET    /hooks/:id/frames/:frame               { frame: { …, sealed } }
//   DELETE /hooks/:id/frames/:frame
//
// The hook key is the account's: an X25519 pair made by the first computer that needs one. Its private half is held on
// the service only as a held record sealed under the account data key (`sealRecord`, kind `record`, at
// `tag("hookkey")`), so every computer of the keyring reads it, and the key's rotation re-seals it as it re-seals every
// record (account-keys.ts `reseal`). It is opened in memory and never written anywhere here.
import { openRecord, sealRecord, tagOf } from '../account-key.ts';
import { newHookKey, secretHash, type HookKeyPair } from '../hook-frames.ts';
import { HeldApi, type ServiceCall } from './held-api.ts';
import { ServiceRefusal } from './service.ts';

export interface HookLinkDeps {
  /** The service and the account's key now, or null when Kestrel Connect is not up. */
  link(): { call: ServiceCall; key: { idKey: Buffer; adk: Buffer; generation: number } } | null;
  /** The account data key of an earlier generation, for a record not yet re-sealed. */
  keyFor(generation: number): Buffer;
}

export interface FrameMeta {
  id: string;
  hook: string;
  keyId: string;
  bytes: number;
  seq: number;
  receivedAt: number;
  expiresAt: number;
}

export const NOT_CONNECTED = 'An incoming hook needs Kestrel Connect on, signed in and connected, and this computer let into your account.';
const FRAMES_PAGE = 50;

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const metaOf = (v: unknown): FrameMeta | null => {
  const f = obj(v);
  return str(f.id) && str(f.hook) && str(f.keyId) ? { id: str(f.id), hook: str(f.hook), keyId: str(f.keyId), bytes: num(f.bytes), seq: num(f.seq), receivedAt: num(f.receivedAt), expiresAt: num(f.expiresAt) } : null;
};

export class HookLink {
  /** The hook key, once read or made; dropped when the account's key changes. */
  private key: { generation: number; idKey: string; pair: HookKeyPair } | null = null;
  private making: Promise<HookKeyPair> | null = null;

  constructor(private readonly deps: HookLinkDeps) {}

  private up() {
    const link = this.deps.link();
    if (!link) throw new ServiceRefusal(503, 'not-connected', NOT_CONNECTED);
    return link;
  }

  /** The account's hook key: read from its sealed record, or made, held and published when the account has none. */
  hookKey(): Promise<HookKeyPair> {
    const link = this.up();
    const idKey = link.key.idKey.toString('base64url');
    if (this.key && this.key.idKey === idKey) return Promise.resolve(this.key.pair);
    this.making ??= this.readOrMake(link).finally(() => (this.making = null));
    return this.making;
  }

  private async readOrMake(link: NonNullable<ReturnType<HookLinkDeps['link']>>, again = true): Promise<HookKeyPair> {
    const api = new HeldApi(link.call);
    const id = tagOf(link.key.idKey, 'hookkey');
    const [held] = await api.readRecords([id]);
    let pair: HookKeyPair | null = null;
    if (held?.body) {
      const v = obj(openRecord(this.deps.keyFor(held.generation), held.body, 'record', id, held.generation));
      if (str(v.keyId) && str(v.publicKey) && str(v.privateKey)) pair = { keyId: str(v.keyId), publicKey: Buffer.from(str(v.publicKey), 'base64url'), privateKey: Buffer.from(str(v.privateKey), 'base64url') };
    }
    if (!pair) {
      pair = newHookKey();
      const value = { keyId: pair.keyId, publicKey: pair.publicKey.toString('base64url'), privateKey: pair.privateKey.toString('base64url') };
      // Made only where none is held: a second computer making one at the same moment is refused by `ifVersion` and reads that one.
      try {
        await api.putRecord(id, { generation: link.key.generation, session: null, project: null, ifVersion: null, body: sealRecord(link.key.adk, 'record', id, link.key.generation, value) });
      } catch (error) {
        if (again && error instanceof ServiceRefusal && error.code === 'record-changed') return this.readOrMake(link, false);
        throw error;
      }
    }
    // The service seals to the public half it holds; published again when it holds another or none.
    const listed = obj(await link.call('GET', '/hooks'));
    if (str(obj(listed.key).keyId) !== pair.keyId) await link.call('PUT', '/hooks/key', { keyId: pair.keyId, publicKey: pair.publicKey.toString('base64url') });
    this.key = { generation: link.key.generation, idKey: link.key.idKey.toString('base64url'), pair };
    return pair;
  }

  /** A hook made, or its secret replaced: the service holds only the secret's SHA-256. */
  async putHook(id: string, secret: string): Promise<void> {
    await this.hookKey();
    await this.up().call('PUT', `/hooks/${encodeURIComponent(id)}`, { secretHash: secretHash(secret) });
  }

  async deleteHook(id: string): Promise<void> {
    try {
      await this.up().call('DELETE', `/hooks/${encodeURIComponent(id)}`);
    } catch (error) {
      if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
    }
  }

  /** The hooks the service holds, and how many frames wait in each. */
  async hooks(): Promise<{ id: string; waiting: number }[]> {
    const answer = obj(await this.up().call('GET', '/hooks'));
    return (Array.isArray(answer.hooks) ? answer.hooks : []).flatMap((h) => (str(obj(h).id) ? [{ id: str(obj(h).id), waiting: num(obj(h).waiting) }] : []));
  }

  /** Whether anything arrived since `since`, and the number to ask from next. */
  async changes(since: number): Promise<{ hooks: Set<string>; next: number }> {
    const hooks = new Set<string>();
    let at = since;
    for (;;) {
      const page = obj(await this.up().call('GET', `/hooks/changes?since=${at}&limit=${FRAMES_PAGE}`));
      for (const c of Array.isArray(page.changes) ? page.changes : []) if (str(obj(c).hook)) hooks.add(str(obj(c).hook));
      const next = num(page.next);
      if (page.more !== true || next <= at) return { hooks, next: Math.max(next, at) };
      at = next;
    }
  }

  /** The frames waiting in a hook, oldest first, every page. */
  async frames(hook: string): Promise<FrameMeta[]> {
    const out: FrameMeta[] = [];
    let after = 0;
    for (;;) {
      const page = obj(await this.up().call('GET', `/hooks/${encodeURIComponent(hook)}/frames?after=${after}&limit=${FRAMES_PAGE}`));
      for (const f of Array.isArray(page.frames) ? page.frames : []) {
        const meta = metaOf(f);
        if (meta) out.push(meta);
      }
      const next = num(page.next);
      if (page.more !== true || next <= after) return out;
      after = next;
    }
  }

  /** One frame's sealed body, or null when it is gone (taken by another computer, or expired). */
  async sealed(hook: string, frame: string): Promise<string | null> {
    try {
      return str(obj(obj(await this.up().call('GET', `/hooks/${encodeURIComponent(hook)}/frames/${encodeURIComponent(frame)}`)).frame).sealed) || null;
    } catch (error) {
      if (error instanceof ServiceRefusal && error.status === 404) return null;
      throw error;
    }
  }

  async deleteFrame(hook: string, frame: string): Promise<void> {
    try {
      await this.up().call('DELETE', `/hooks/${encodeURIComponent(hook)}/frames/${encodeURIComponent(frame)}`);
    } catch (error) {
      if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
    }
  }
}
