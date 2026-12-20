// A factory's incoming addresses (Factories design, sections 7 and 16: "A factory can have many incoming webhook urls,
// too"). Each is an input of the factory of its own (shared/factory-inputs.ts), with a short name the user gives it, its
// own id, address and secret, its own optional signature check and de-duplication field, its own switch, and optionally
// a workflow and project it always goes to. Making one makes an id and an address secret here, registers the id and the
// secret's SHA-256 with Kestrel Connect (the account's hook key published first), keeps the secret in the sealed store
// (hook-secrets.ts) and saves the input. The address is answered once, for the user to copy; afterwards it is shown only
// as set or not set, and rotating makes a new one. Rotating, configuring and removing one never touches another.
//
// The service keeps a bounded number of hooks per account, which it says in its config (`hooksPerAccount`); reaching it
// is refused with the reason, the number read from the service and never written here. What a sender posts passes
// through Kestrel Connect, so an address is refused for a factory whose every project is kept off it, and one pinned to
// a kept-off project; what arrives through an address is never routed to a kept-off project (the intake and the
// foreman refuse it). Every refusal says why.
import { newHookId, newHookSecret } from '../../connect/hook-frames.ts';
import type { HookLink } from '../../connect/link/hooks.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import { ServiceRefusal } from '../../connect/link/service.ts';
import { pinOf, pinnedProject, type FactoryInput, type InputPin } from '@kestrel/agent-contract/shared/factory-inputs';
import type { HookInput, HookState } from '@kestrel/agent-contract/shared/workflow-input';
import type { FactoriesService } from '../../factories/service.ts';
import type { HookSecretStore } from './hook-secrets.ts';

export const NO_ADDRESS = 'Kestrel Connect did not say where senders post to; try again once it is connected.';
export const hookKeptOffRefusal = (project: string): string => `${project} is kept off Kestrel Connect, and what a sender posts to an address passes through it. Switch "Keep off Kestrel Connect" off for the project in its Settings, or send this address elsewhere.`;
export const ALL_KEPT_OFF = 'Every project of this factory is kept off Kestrel Connect, and what a sender posts to an address passes through it. Switch "Keep off Kestrel Connect" off for one of them first.';
export const hooksFullRefusal = (limit: number): string => `Kestrel Connect keeps at most ${limit} incoming address${limit === 1 ? '' : 'es'} for one account, and this account has ${limit}. Remove one you no longer use first.`;
export const NOT_HELD_HERE = "This computer does not hold this address's secret. Rotate the address here first.";

export interface FactoryHooksDeps {
  factories: Pick<FactoriesService, 'withInputs' | 'allInputs' | 'saveInput' | 'removeInput' | 'inputProblem'>;
  link: Pick<HookLink, 'putHook' | 'deleteHook' | 'hooks'>;
  secrets: HookSecretStore;
  /** The address a sender posts to, or null when the service has not said. */
  address(id: string, secret: string): Promise<string | null>;
  /** How many hooks the service keeps for one account (its config's `hooksPerAccount`), or null when it does not say. */
  limit(): Promise<number | null>;
  /** The project's name when the repository's project is kept off Kestrel Connect, else null. */
  keptOff(repository: string): Promise<string | null>;
  /** The project a workflow, given by id or by name as a pin may give it, is tied to (a repository key, or `all`); null when there is no such workflow. */
  workflowProject(workflow: string): Promise<string | null>;
  /** Told after this computer's hook secrets changed, so frames left for want of one are looked at again. */
  secretsChanged?(): void;
  /** This computer's device id on the account; null without one. */
  me?(): string | null;
  /** The signing secret set or cleared on the computer that holds the hook's secrets, sealed to it through the funnel (`hook.signing`). */
  signingThere?(machine: string, factoryId: string, inputId: string, signing: string | null): Promise<unknown>;
  /** Where the `heldOn` backfill's version is kept on this computer (a setting); absent, it is not run. */
  backfillMark?: { get(): Promise<string | null>; put(value: string): Promise<void> };
}

/** Raise to run the backfill of `heldOn` again on every computer. */
export const HELD_ON_BACKFILL = '1';

/** What making or changing an address takes. */
export interface HookOptions {
  name?: string;
  on?: boolean;
  pin?: InputPin | null;
  collect?: string | null;
  signature?: string | null;
  dedupe?: string | null;
  /** The sender's signing secret, kept only in the sealed store here; null clears it. */
  signing?: string | null;
}

type HookOf = FactoryInput & { spec: HookInput & { id: string } };
const isHook = (i: FactoryInput): i is HookOf => i.spec.kind === 'hook' && typeof i.spec.id === 'string';

/** An address of a factory as its page shows it: never the address or a secret. */
export interface FactoryHookState extends HookState {
  input: string;
  name: string;
  on: boolean;
  pin: InputPin | null;
  collect?: string;
}

export class FactoryHooks {
  constructor(private readonly deps: FactoryHooksDeps) {}

  private async hookOf(factoryId: string, inputId: string): Promise<HookOf> {
    const found = await this.deps.factories.withInputs(factoryId);
    if (!found) throw new Refused('There is no such factory.');
    const input = found.inputs.find((i) => i.id === inputId);
    if (!input || !isHook(input)) throw new Refused(`${found.factory.name} has no such incoming address.`);
    return input;
  }

  /** Refused when what a sender posts could only reach kept-off projects, or the address is pinned to one. */
  private async allowed(factoryId: string, pin: InputPin | null | undefined): Promise<void> {
    const found = await this.deps.factories.withInputs(factoryId);
    if (!found) throw new Refused('There is no such factory.');
    // Where the pin really sends work: its own project, else the one its workflow is tied to. Read as it will be stored
    // (`pinOf`), so what is checked here is what is saved: an empty project is none.
    const stored = pinOf(pin);
    const project = stored ? pinnedProject(stored, await this.deps.workflowProject(stored.workflow)) : null;
    if (project) {
      const kept = await this.deps.keptOff(project);
      if (kept) throw new Refused(hookKeptOffRefusal(kept));
    }
    const off = await Promise.all(found.factory.projects.map((p) => this.deps.keptOff(p)));
    if (found.factory.projects.length > 0 && off.every((k) => k !== null)) throw new Refused(ALL_KEPT_OFF);
  }

  /** A new address for a factory, named. Answers the address, once. */
  async create(factoryId: string, opts: HookOptions & { name: string }): Promise<{ input: string; address: string }> {
    await this.allowed(factoryId, opts.pin);
    if (opts.signature && !opts.signing) throw new Refused("Paste the sender's signing secret, or leave the signature header out.");
    const limit = await this.deps.limit();
    if (limit !== null && (await this.deps.factories.allInputs()).filter((r) => r.input.spec.kind === 'hook').length >= limit) throw new Refused(hooksFullRefusal(limit));
    const id = newHookId();
    const secret = newHookSecret();
    const address = await this.deps.address(id, secret);
    if (!address) throw new Refused(NO_ADDRESS);
    const me = this.deps.me?.() ?? null;
    const raw = { name: opts.name, on: opts.on ?? true, pin: opts.pin ?? null, collect: opts.collect ?? null, spec: { kind: 'hook', id, signature: opts.signature ?? null, dedupe: opts.dedupe ?? null, ...(me ? { heldOn: me } : {}) } };
    // Checked as the factory will save it before anything is registered, so a refusal leaves nothing behind.
    const problem = await this.deps.factories.inputProblem(factoryId, null, raw);
    if (problem) throw new Refused(problem);
    try {
      await this.deps.link.putHook(id, secret);
    } catch (error) {
      if (limit === null && /too-many|as many hooks/i.test(String((error as Error).message))) throw new Refused('Kestrel Connect keeps no more incoming addresses for this account. Remove one you no longer use first.');
      // The service's own refusal (not connected, signed out) is said as it is, never as an internal error.
      if (error instanceof ServiceRefusal) throw new Refused(error.message);
      throw error;
    }
    try {
      await this.deps.secrets.write({ ...(await this.deps.secrets.read()), [id]: { address: secret, signing: opts.signing ?? null } });
      const input = await this.deps.factories.saveInput(factoryId, null, raw);
      return { input: input.id, address };
    } catch (error) {
      await this.deps.link.deleteHook(id).catch(() => undefined);
      await this.forget(id);
      throw error;
    }
  }

  /** A new secret for one address: its old address stops working at once. Answers the new address, once. */
  async rotate(factoryId: string, inputId: string): Promise<{ input: string; address: string }> {
    const hook = await this.hookOf(factoryId, inputId);
    await this.allowed(factoryId, hook.pin);
    const secret = newHookSecret();
    const address = await this.deps.address(hook.spec.id, secret);
    if (!address) throw new Refused(NO_ADDRESS);
    await this.deps.link.putHook(hook.spec.id, secret);
    const book = await this.deps.secrets.read();
    await this.deps.secrets.write({ ...book, [hook.spec.id]: { address: secret, signing: book[hook.spec.id]?.signing ?? null } });
    // Rotated here: this computer holds its secrets from now on, and every computer's page says so.
    const me = this.deps.me?.() ?? null;
    if (me && hook.spec.heldOn !== me) await this.deps.factories.saveInput(factoryId, inputId, { name: hook.name, on: hook.on, pin: hook.pin, collect: hook.collect ?? null, spec: { ...hook.spec, heldOn: me } });
    return { input: inputId, address };
  }

  /**
   * One address's name, switch, pin, signature header and de-duplication field saved as the input (checked as every
   * input is); the signing secret goes to the sealed store here, `null` clears it, absent leaves it. A new header with no
   * secret held here is refused, as when it is made. Nothing is saved when nothing changed.
   */
  async configure(factoryId: string, inputId: string, change: HookOptions): Promise<FactoryHookState> {
    const hook = await this.hookOf(factoryId, inputId);
    if (change.pin !== undefined) await this.allowed(factoryId, change.pin);
    const book = await this.deps.secrets.read();
    const held = book[hook.spec.id];
    const signature = change.signature === undefined ? hook.spec.signature : change.signature;
    const dedupe = change.dedupe === undefined ? hook.spec.dedupe : change.dedupe;
    // Held on another computer: its signing secret is set there, sealed to it; the rest is the account's, saved here.
    const there = !held && change.signing !== undefined ? this.holderOf(hook) : null;
    const signing = change.signing === undefined ? (held?.signing ?? null) : change.signing;
    if (change.signing !== undefined && !held && !there) throw new Refused(NOT_HELD_HERE);
    if (signature && signature !== hook.spec.signature && !signing && !(this.holderOf(hook) && change.signing === undefined)) throw new Refused("Paste the sender's signing secret, or leave the signature header out.");
    // A pin to the same workflow and project that carries no answers keeps the ones saved (a rename must not lose them).
    const samePin = change.pin && hook.pin && change.pin.workflow === hook.pin.workflow && change.pin.project === hook.pin.project;
    const pin = change.pin === undefined ? hook.pin : samePin && !change.pin!.options && hook.pin!.options ? { ...change.pin!, options: hook.pin!.options } : change.pin;
    const heldOn = hook.spec.heldOn ? { heldOn: hook.spec.heldOn } : {};
    const next = { name: change.name ?? hook.name, on: change.on ?? hook.on, pin, collect: change.collect === undefined ? hook.collect ?? null : change.collect, spec: { kind: 'hook', id: hook.spec.id, signature, dedupe, ...heldOn } };
    if (JSON.stringify(next) !== JSON.stringify({ name: hook.name, on: hook.on, pin: hook.pin, collect: hook.collect ?? null, spec: { kind: 'hook', id: hook.spec.id, signature: hook.spec.signature, dedupe: hook.spec.dedupe, ...heldOn } })) {
      await this.deps.factories.saveInput(factoryId, inputId, next);
    }
    // Set where it is held once the account's part is saved, so a refusal here sends nothing there.
    if (there) await this.deps.signingThere!(there, factoryId, inputId, change.signing ?? null);
    if (held && signing !== held.signing) {
      await this.deps.secrets.write({ ...(await this.deps.secrets.read()), [hook.spec.id]: { ...held, signing } });
      this.deps.secretsChanged?.();
    }
    return (await this.state(factoryId)).find((h) => h.input === inputId)!;
  }

  /**
   * Once per `HELD_ON_BACKFILL`, durably: names this computer as the holder of every address it holds the secret of and
   * that says no holder yet (made before `heldOn`), so Clear and Replace reach it from any computer. The mark is written
   * only after every save went through, so a stop or a failure part way runs it again. Null while this computer has no
   * account id yet: the caller tries again.
   */
  async backfillHeldOn(): Promise<number | null> {
    const me = this.deps.me?.() ?? null;
    const mark = this.deps.backfillMark;
    if (!mark || (await mark.get()) === HELD_ON_BACKFILL) return 0;
    // No account id yet: null, and it is tried again.
    if (!me) return null;
    const book = await this.deps.secrets.read();
    let named = 0;
    for (const { factory, input } of await this.deps.factories.allInputs()) {
      if (!isHook(input) || input.spec.heldOn || !book[input.spec.id]) continue;
      await this.deps.factories.saveInput(factory.id, input.id, { name: input.name, on: input.on, pin: input.pin, collect: input.collect ?? null, spec: { ...input.spec, heldOn: me } });
      named++;
    }
    await mark.put(HELD_ON_BACKFILL);
    return named;
  }

  /** The other computer that holds a hook's secrets, when it says and one can be asked; null when it is this one or unknown. */
  private holderOf(hook: HookOf): string | null {
    const on = hook.spec.heldOn;
    return on && on !== this.deps.me?.() && this.deps.signingThere ? on : null;
  }

  /** One address removed from the service and its factory: what was waiting in it is deleted. No other is touched. */
  async remove(factoryId: string, inputId: string): Promise<{ removed: string }> {
    const hook = await this.hookOf(factoryId, inputId);
    await this.deps.link.deleteHook(hook.spec.id).catch((error: unknown) => {
      // One the service no longer has is gone already.
      if (!/no such hook|unknown-hook|404/i.test(String((error as Error)?.message))) throw error;
    });
    await this.forget(hook.spec.id);
    return this.deps.factories.removeInput(factoryId, inputId);
  }

  /** Every address of a factory removed from the service, before the factory itself is deleted. */
  async removeAll(factoryId: string): Promise<void> {
    const found = await this.deps.factories.withInputs(factoryId);
    for (const input of (found?.inputs ?? []).filter(isHook)) await this.remove(factoryId, input.id);
  }

  /** What a factory's page shows of its addresses: set or not set, and how many frames wait in each. */
  async state(factoryId: string, opts: { ask: boolean } = { ask: false }): Promise<FactoryHookState[]> {
    // On first read too, for a computer that had no account id at startup.
    await this.backfillHeldOn().catch(() => 0);
    const found = await this.deps.factories.withInputs(factoryId);
    const hooks = (found?.inputs ?? []).filter(isHook);
    if (hooks.length === 0) return [];
    const book = await this.deps.secrets.read();
    const waiting = opts.ask ? await this.deps.link.hooks().catch(() => []) : [];
    return hooks.map((h) => ({
      input: h.id, name: h.name, on: h.on, pin: h.pin, ...(h.collect ? { collect: h.collect } : {}),
      id: h.spec.id, address: Boolean(book[h.spec.id]), signature: h.spec.signature, signing: Boolean(book[h.spec.id]?.signing), dedupe: h.spec.dedupe,
      waiting: opts.ask ? (waiting.find((w) => w.id === h.spec.id)?.waiting ?? null) : null,
      ...(h.spec.heldOn ? { heldOn: h.spec.heldOn } : {}),
    }));
  }

  private async forget(id: string): Promise<void> {
    const { [id]: _gone, ...rest } = await this.deps.secrets.read();
    await this.deps.secrets.write(rest);
  }
}
