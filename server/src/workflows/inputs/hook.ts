// A factory's incoming addresses (Factories design, sections 7 and 16), the computer's side: one hook per address. What a sender posts is sealed by Kestrel
// Connect to the account's hook key at once; here frames are found through the service's change feed (the `changed`
// notice and `GET /hooks/changes`), opened with the hook key, and checked before anything is started:
// - the sender's HMAC-SHA256 signature over the raw body, when the input names its header, compared in constant time;
//   a computer that does not hold the signing secret leaves the frame for one that does;
// - de-duplication by a JSON pointer into the body, when the input names one; else the frame itself is the key.
// A checked frame goes to the intake (one computer takes it) and is deleted from the service only by the computer that
// wrote its arrival record (`frameIsOurs`); a computer told to wait, or that another took it, leaves it there. One
// that fails a check is deleted and counted per address, never taken; the factory's page says how many and why, never
// what. No
// sender is named here: a hook takes whatever posts a body to its address.
//
// Nothing of a frame is logged or kept but the arrival, bounded (shared/workflow-input.ts), and an arrival with a key
// shape in it stays on this computer (shared/account-runs.ts).
import { openHookFrame, pointerValue, signatureMatches, type OpenedFrame } from '../../connect/hook-frames.ts';
import type { HookLink } from '../../connect/link/hooks.ts';
import { boundedArrival, type Arrival, type HookInput } from '@kestrel/agent-contract/workflows';
import type { HookSecretStore } from './hook-secrets.ts';
import type { TakeAnswer } from './intake.ts';
import type { InputRef, InputSource } from './sources.ts';

/** Why a frame was dropped: said on the factory's page with a count per address (`HOOK_DROP_WORDS`), never with what it held. */
export type HookDropReason = 'unopened' | 'unsigned' | 'badSignature' | 'noDedupe' | 'keptOff';

export interface HookSourceDeps {
  link: Pick<HookLink, 'hookKey' | 'changes' | 'frames' | 'sealed' | 'deleteFrame'>;
  /** Whether Kestrel Connect is up: with it down there is nothing to read. */
  connected(): boolean;
  secrets: Pick<HookSecretStore, 'read'>;
  /** Whether an address may take nothing because of a project kept off Kestrel Connect (it is pinned to one). */
  keptOff(ref: InputRef): Promise<boolean>;
  /** The service's `changed` notice. */
  onNotice(listener: () => void): () => void;
}

export interface HookCounts {
  /** Frames dropped, by reason, since this computer started. */
  dropped: Partial<Record<HookDropReason, number>>;
}

/** A hook's arrival: the body as text (bounded by the intake), a little of what came with it, and its key. */
export function hookArrival(ref: InputRef, input: HookInput & { id: string }, frame: OpenedFrame, dedupe: string | null): Arrival {
  const type = frame.headers.find(([n]) => n === 'content-type')?.[1] ?? '';
  return boundedArrival({
    factory: ref.factory.id,
    input: ref.input.id,
    text: frame.body.toString('utf8'),
    data: { received: new Date(frame.receivedAt).toISOString(), ...(type ? { type } : {}) },
    key: dedupe !== null ? `hook|${input.id}|${dedupe}` : `hook|${input.id}|frame|${frame.frame}`,
    from: { kind: 'hook', label: `the address ${ref.input.name}`, repository: null },
  });
}

/** The check a frame must pass, pure: why it is dropped, `held` when this computer cannot check it, or the arrival's key part. */
/**
 * What tells the hook source to look again: the service's notices, and a change to this computer's hook secrets (a
 * signing secret pasted here, for frames left waiting for it). One set of listeners for both.
 */
export function hookNotices(service: (listener: () => void) => () => void): { onNotice(listener: () => void): () => void; secretsChanged(): void } {
  const listeners = new Set<() => void>();
  return {
    onNotice(listener) {
      listeners.add(listener);
      const off = service(listener);
      return () => {
        listeners.delete(listener);
        off();
      };
    },
    secretsChanged: () => listeners.forEach((listener) => listener()),
  };
}

export function checkFrame(input: HookInput, frame: OpenedFrame, signing: string | null): { drop: HookDropReason } | { held: true } | { dedupe: string | null } {
  if (input.signature) {
    if (!signing) return { held: true };
    const header = frame.headers.find(([n]) => n === input.signature!.toLowerCase())?.[1] ?? null;
    if (!header) return { drop: 'unsigned' };
    if (!signatureMatches(frame.body, signing, header)) return { drop: 'badSignature' };
  }
  if (!input.dedupe) return { dedupe: null };
  let body: unknown;
  try {
    body = JSON.parse(frame.body.toString('utf8'));
  } catch {
    return { drop: 'noDedupe' };
  }
  const value = pointerValue(body, input.dedupe);
  return value === null ? { drop: 'noDedupe' } : { dedupe: value };
}

/** Whether this computer recorded the arrival a frame made, and so is the one to delete the frame. */
export const frameIsOurs = (answer: TakeAnswer): boolean => answer.taken === 'started' || answer.taken === 'collected' || (answer.taken === 'done' && answer.recorded);

/** The key the counts of one address are kept under. */
const countKey = (factory: string, input: string): string => `${factory}|${input}`;

export function hookInputSource(deps: HookSourceDeps): InputSource & { counts(factory: string, input: string): HookCounts } {
  const frameOf = new WeakMap<Arrival, { hook: string; frame: string }>();
  const counts = new Map<string, HookCounts>();
  /** Frames seen this run that are settled or left for another computer: not opened again. */
  const leftAlone = new Set<string>();
  let since = 0;
  /** The hooks to read at the next look though nothing changed there: one with a frame waiting, or whose look was cut short. */
  const pending = new Set<string>();
  const looked = new Set<string>();

  const count = (at: string, reason: HookDropReason) => {
    const c = counts.get(at) ?? { dropped: {} };
    counts.set(at, { dropped: { ...c.dropped, [reason]: (c.dropped[reason] ?? 0) + 1 } });
  };
  const drop = async (ref: InputRef, hook: string, frame: string, reason: HookDropReason) => {
    count(countKey(ref.factory.id, ref.input.id), reason);
    await deps.link.deleteFrame(hook, frame);
  };

  return {
    kind: 'hook',
    counts: (factory, input) => counts.get(countKey(factory, input)) ?? { dropped: {} },
    async look(refs: readonly InputRef[]): Promise<Arrival[]> {
      if (!deps.connected()) return [];
      const using = refs.flatMap((ref) => (ref.input.spec.kind === 'hook' && ref.input.spec.id ? [{ ref, input: { ...ref.input.spec, id: ref.input.spec.id } }] : []));
      if (using.length === 0) return [];
      // Only the hooks that changed since the last look, those that still had frames waiting then, and any not looked at yet.
      const changed = await deps.link.changes(since);
      since = changed.next;
      const look = using.filter((u) => !looked.has(u.input.id) || changed.hooks.has(u.input.id) || pending.has(u.input.id));
      if (look.length === 0) return [];
      for (const u of look) pending.add(u.input.id);
      const key = await deps.link.hookKey();
      const secrets = await deps.secrets.read();
      const out: Arrival[] = [];
      for (const { ref, input } of look) {
        looked.add(input.id);
        const frames = await deps.link.frames(input.id);
        const kept = await deps.keptOff(ref);
        let waiting = false;
        for (const meta of frames) {
          if (leftAlone.has(meta.id)) continue;
          if (kept) {
            await drop(ref, input.id, meta.id, 'keptOff');
            continue;
          }
          const sealed = await deps.link.sealed(input.id, meta.id);
          if (sealed === null) continue;
          let frame: OpenedFrame;
          try {
            frame = openHookFrame(sealed, key, input.id, meta.id);
          } catch {
            await drop(ref, input.id, meta.id, 'unopened');
            continue;
          }
          const checked = checkFrame(input, frame, secrets[input.id]?.signing ?? null);
          if ('drop' in checked) {
            await drop(ref, input.id, meta.id, checked.drop);
            continue;
          }
          if ('held' in checked) {
            // Left for a computer that has the signing secret, and looked at again here once this one has it: the hook
            // stays among those with frames waiting, so the next look reads it without a restart.
            waiting = true;
            continue;
          }
          const arrival = hookArrival(ref, input, frame, checked.dedupe);
          frameOf.set(arrival, { hook: input.id, frame: meta.id });
          waiting = true;
          out.push(arrival);
        }
        if (!waiting) pending.delete(input.id);
      }
      return out;
    },
    async settled(arrival, answer) {
      const at = frameOf.get(arrival);
      if (!at) return;
      // Not opened again by this run either way. Deleted only by the computer that wrote its arrival record: one told
      // another took it, or that it is not its to take, or refused it, leaves the frame on the service, so a frame is
      // never lost when the computer holding the claim goes away before it records it.
      leftAlone.add(at.frame);
      if (frameIsOurs(answer)) await deps.link.deleteFrame(at.hook, at.frame);
    },
    onChange: (kick) => deps.onNotice(kick),
  };
}
