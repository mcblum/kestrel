// The one funnel for operations on an item one computer of the account holds (Matt, 2026-12-20: "100% of these
// operations happening in the same way, and no other way in"). An operation names its item in the Connect list
// (`held` in shared/connect-ops.ts). Its handler is registered here once. `perform` is the only way to carry it
// out: it finds the computer that holds the item and runs the handler there, here by calling it, elsewhere by asking
// that computer, whose dispatcher hands the request to `receive`. `receive` checks the item is held here and never
// passes it on again. No route, tool, card or other module asks another computer for such an operation itself, or
// carries one out without the funnel: server/src/held/one-way.test.ts fails the build if any does. Pure: the server
// gives it the port to the other computers.
import { Refused } from '@kestrel/agent-contract/core';
import { CONNECT_OPS, heldOf, type ConnectOp, type ConnectOpArgs } from '@kestrel/agent-contract/connect';
import { answerLate, AT, noSuchItem, notConnected, notHeldHere, type HeldBy, type HeldKind } from '@kestrel/agent-contract/core';

/**
 * How an attempt ended (`attempt`): the transport's answer, with the computer that held the item (null for this one)
 * and its kind. `reached: false` is unknown, never a refusal: whatever was sent may be sent again under the same id.
 * `unconnected`: this computer is not connected to the account, so nothing was sent anywhere.
 */
export type Attempted =
  | { ok: true; result: unknown; machine: string | null }
  | { ok: false; reached: boolean; reason: string; field?: string; failed?: true; late?: true; notSent?: true; unconnected?: true; kind: HeldKind; machine: string | null };

/** Where an item is: on this computer, or on another the account names by its id. */
export type Holder = { here: true } | { here: false; machine: string };

/** How a kind of item is found: null when no computer of the account is known to hold one by that id. */
export type FindHolder = (id: string) => Promise<Holder | null>;

/**
 * What an operation does on the computer that holds its item, with its arguments already checked. `from` is the device
 * of the account that asked over Connect (checked by the channel), or null when it was asked on this computer.
 */
export type CarryOut<K extends ConnectOp> = (args: ConnectOpArgs[K], from: string | null) => Promise<unknown>;

type AnyCarryOut = (args: never, from: string | null) => Promise<unknown>;

/**
 * The holder was asked and its answer never came (timed out, or the call failed on the way): unknown, never a refusal.
 * A caller that can send again safely (under the same idempotency key) tells it from a refusal by this class.
 */
export class NotAnswered extends Refused {
  readonly late: boolean;

  constructor(message: string, late: boolean) {
    super(message);
    this.late = late;
  }
}

/** The computer that holds the item was reached, but cannot say what was done: its work broke, or what it asked never answered. */
export class HeldFailed extends Refused {}

/** A refusal as it is answered to whoever asked, here or on another computer. `failed`: no refusal, but unknown (`HeldFailed`). */
export const refusalOf = (error: Refused): { ok: false; reason: string; field?: string; failed?: true } => ({
  ok: false,
  reason: error.message,
  ...(error.field ? { field: error.field } : {}),
  ...(error instanceof NotAnswered || error instanceof HeldFailed ? { failed: true as const } : {}),
});

export interface PerformOptions {
  /** For an operation asked of a chosen computer (`by: AT`): that computer's id. Never for any other. */
  at?: string;
  timeoutMs?: number;
  /** The person asked again: a computer this one marked resting is tried now rather than refused at once. */
  fresh?: boolean;
}

/** What another computer said: its answer, its refusal, or that it did not answer in time (`late`: unknown). */
export type HeldAnswer = { ok: true; result: unknown } | { ok: false; reason: string; field?: string; failed?: true; reached?: boolean; late?: true; notSent?: true };

/** The account's other computers, as the server's Connect link reaches them. */
export interface HeldPort {
  ask(machine: string, op: ConnectOp, args: Record<string, unknown>, opts?: { timeoutMs?: number; fresh?: boolean }): Promise<HeldAnswer>;
}

export interface FunnelOptions {
  /** The account's other computers; null while this one is not connected (read at each call, as it changes). */
  port: () => HeldPort | null;
  /** What the account calls a computer, or null when it no longer lists it. What people read names it so, never its id. */
  nameOf?: (machine: string) => string | null;
}

/** Said when the account no longer lists the computer. */
const UNNAMED = 'That computer';

export class HeldFunnel {
  private readonly holders = new Map<HeldKind, FindHolder>();
  private readonly handlers = new Map<ConnectOp, AnyCarryOut>();

  private readonly options: FunnelOptions;

  constructor(options: FunnelOptions) {
    this.options = options;
  }

  /** How items of a kind are found. Once per kind. */
  holdersOf(kind: HeldKind, find: FindHolder): this {
    if (this.holders.has(kind)) throw new Error(`Holders of ${kind} are already registered.`);
    this.holders.set(kind, find);
    return this;
  }

  /** What an operation does where its item is held. Once per operation, and only for an operation that names an item. */
  handle<K extends ConnectOp>(op: K, carryOut: CarryOut<K>): this {
    if (!heldOf(op)) throw new Error(`${op} does not name an item it acts on (held in connect-ops.ts), so it cannot go through the funnel.`);
    if (this.handlers.has(op)) throw new Error(`${op} already has a handler.`);
    this.handlers.set(op, carryOut as AnyCarryOut);
    return this;
  }

  /** Which operations and kinds are registered: the build checks every held operation is (one-way.test.ts). */
  registered(): { ops: ConnectOp[]; kinds: HeldKind[] } {
    return { ops: [...this.handlers.keys()], kinds: [...this.holders.keys()] };
  }

  /** Whether the funnel carries an operation; the dispatcher hands every such request to `receive`. */
  carries(op: ConnectOp): boolean {
    return heldOf(op) !== null;
  }

  /**
   * The only way to carry out an operation on a held item, from a route, a tool, a card or a phone's request on the
   * computer it reached first: the same handler, on whichever computer holds the item.
   */
  async perform<K extends ConnectOp>(op: K, args: ConnectOpArgs[K], opts?: PerformOptions): Promise<unknown> {
    return (await this.performWhere(op, args, opts)).result;
  }

  /**
   * `perform`, also saying which computer carried it out (null: this one), for a caller that shows the result as being
   * on that computer (a file added to a project several computers hold). Throws as `perform` does.
   */
  async performWhere<K extends ConnectOp>(op: K, args: ConnectOpArgs[K], opts?: PerformOptions): Promise<{ result: unknown; machine: string | null }> {
    const answer = await this.attempt(op, args, opts);
    if (answer.ok) return { result: answer.result, machine: answer.machine };
    if (answer.late && answer.machine) throw new NotAnswered(answerLate(answer.kind, this.nameOf(answer.machine)), true);
    // This computer not connected to the account at all is a plain refusal; a holder the link could not reach (offline,
    // `notSent`) is no answer, and what was sent is kept for later.
    if (!answer.reached && answer.machine && !answer.unconnected) throw new NotAnswered(answer.reason, false);
    if (answer.failed) throw new HeldFailed(answer.reason);
    throw new Refused(answer.reason, answer.field);
  }

  /**
   * `perform`, answered rather than thrown, for a caller that must tell a holder that refused (drop what it sent) from
   * one that was not reached or answered late (keep it and send it again under the same id): a report's outbox, a
   * tool that words "did not answer". Never throws a refusal; an argument or routing mistake still throws.
   */
  async attempt<K extends ConnectOp>(op: K, args: ConnectOpArgs[K], opts?: PerformOptions): Promise<Attempted> {
    const { held, carryOut } = this.route(op);
    const checked = this.check(op, args);
    let holder: Holder;
    try {
      holder = await this.find(held, checked, opts?.at);
    } catch (error) {
      if (error instanceof Refused) return { ...refusalOf(error), reached: true, kind: held.kind, machine: null };
      throw error;
    }
    if (holder.here) {
      try {
        return { ok: true, result: await carryOut(checked as never, null), machine: null };
      } catch (error) {
        if (error instanceof Refused) return { ...refusalOf(error), reached: true, kind: held.kind, machine: null };
        throw error;
      }
    }
    const port = this.options.port();
    if (!port) return { ok: false, reached: false, reason: notConnected(held.kind), kind: held.kind, machine: holder.machine, notSent: true, unconnected: true };
    const askOpts = { ...(opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}), ...(opts?.fresh ? { fresh: true } : {}) };
    const answer = await port.ask(holder.machine, op, checked as Record<string, unknown>, Object.keys(askOpts).length ? askOpts : undefined);
    // A late answer is unknown, never a refusal, whatever the transport says of being reached: what was sent is kept and
    // sent again under the same id. A refusal that does not say whether it was reached was.
    if (answer.ok) return { ...answer, machine: holder.machine };
    const reached = answer.late ? false : (answer.reached ?? true);
    // The link knows a computer it could not reach only as "that computer".
    const reason = reached ? answer.reason : answer.reason.replace(/^That computer\b/, () => this.nameOf(holder.machine));
    return { ...answer, reason, reached, kind: held.kind, machine: holder.machine };
  }

  private nameOf(machine: string): string {
    return this.options.nameOf?.(machine) || UNNAMED;
  }

  /**
   * A request another computer (or a phone, `from`) sent for an item: carried out only when this computer holds it,
   * never passed on.
   */
  async receive<K extends ConnectOp>(op: K, args: ConnectOpArgs[K], from: string | null = null): Promise<unknown> {
    const { held, carryOut } = this.route(op);
    const checked = this.check(op, args);
    // Asked of this computer by name: it is the holder by being asked.
    const holder = held.by === AT ? ({ here: true } as const) : await this.find(held, checked);
    if (!holder.here) throw new Refused(notHeldHere(held.kind));
    return carryOut(checked as never, from);
  }

  /** Whether an operation is asked of a computer by name (`by: AT`): whoever receives it is its holder. */
  askedByName(op: ConnectOp): boolean {
    return heldOf(op)?.by === AT;
  }

  private route(op: ConnectOp): { held: HeldBy; carryOut: AnyCarryOut } {
    const held = heldOf(op);
    if (!held) throw new Refused(`${op} is not an operation on an item one computer holds.`);
    const carryOut = this.handlers.get(op);
    if (!carryOut) throw new Refused(`This computer's Kestrel cannot do ${op} yet. Update it to the account's newest version.`);
    return { held, carryOut };
  }

  private check<K extends ConnectOp>(op: K, args: ConnectOpArgs[K]): Record<string, unknown> {
    const checked = CONNECT_OPS[op].check(args as unknown as Record<string, unknown>);
    if (!checked.ok) throw new Refused(checked.reason);
    return checked.value;
  }

  private async find(held: HeldBy, args: Record<string, unknown>, at?: string): Promise<Holder> {
    const find = this.holders.get(held.kind);
    if (!find) throw new Refused(`This computer's Kestrel cannot find a ${held.kind} yet. Update it to the account's newest version.`);
    if ((held.by === AT) !== (at !== undefined)) throw new Error(held.by === AT ? 'Name the computer to ask (at).' : `${held.kind} operations find their computer themselves; do not name one.`);
    const id = held.by === AT ? at : args[held.by];
    if (typeof id !== 'string' || !id) throw new Refused(`Say which ${held.kind} (${held.by}).`);
    const holder = await find(id);
    if (!holder) throw new Refused(noSuchItem(held.kind));
    return holder;
  }
}
