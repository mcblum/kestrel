// Asking an agent to draft a factory, or a change to one (design/new-factory; Factories design, section 15, "New factory
// and changing one: by hand or with an agent"). The person's description starts one session per draft, marked
// `purpose: 'drafting'`: no project, read-only, never Bypass, on the Orchestrate presets first to last (the same choice the
// foreman makes when it has no runner of its own), for Claude, Codex and OpenCode alike. It is told one bounded block
// (`draftingBlock`), reads the account with the read tools, and hands over one whole draft with `factory_draft`, which is
// checked by `draftPlan` before it is accepted. Nothing is saved until the person approves on the review page; then the
// whole draft is applied in one transaction (`FactoriesService.applyDraft`) and its incoming addresses are made, each
// answered once. Request changes is the person's note sent to the same session as its next turn; Discard ends the draft
// and archives its session.
//
// The record (shared/factory-draft.ts) is kept in its own book through the facade, keyed by the session, written only by
// this computer for its own sessions, and travels to the account's other computers, which show it and act on it as here:
// Approve, Request changes, Ask again and Discard go through the funnel (`factory.draft`, factories/held-ops.ts) to the
// computer the draft's session runs on, which does them with `actHere` (Matt, 2026-12-20: no operation is only for the
// computer that holds the item).
import { randomUUID } from 'node:crypto';
import { Refused } from '@kestrel/agent-contract/refused';
import type { FactoryDraftArgs } from '@kestrel/agent-contract/shared/connect-ops';
import { stampSet } from '@kestrel/agent-contract/shared/arrangement';
import { factoryProjectChoice } from '@kestrel/agent-contract/shared/account-factories';
import { NEST_ID, NEST_REFUSAL } from '@kestrel/agent-contract/shared/factory-ids';
import { draftPlan, standInIds, type DraftPlan } from '../shared/factory-draft-check.ts';
import {
  againText, DRAFT_REQUEST_MAX, draftIsOpen, draftKey, draftOf, draftOfArgs, draftingBlock, draftsOf, draftTurnText, DRAFTING_PURPOSE, NO_DRAFT_NOTE, noDrafterReason, reviseText,
  type DraftingContext, type DraftRecord,
} from '@kestrel/agent-contract/shared/factory-draft';
import { holdsKey } from '@kestrel/agent-contract/shared/project-material-record';
import { nextRunner, orchestratorsOf } from '@kestrel/agent-contract/shared/who-does-what';
import type { FieldValue } from '@kestrel/agent-contract/shared/arrangement';
import type { Session } from '@kestrel/agent-contract/model';
import type { SessionRuntime } from '../runtime.ts';
import type { FactoryDraftsBook } from './book.ts';
import { factoryReadText } from './tools.ts';

type ToolName = Parameters<DraftingContext['tool']>[0];

/** What the drafts reach of the runtime. */
export type DraftsRt = Pick<SessionRuntime, 'start' | 'reply' | 'availableAgents' | 'whoDoesWhat' | 'agentScopes' | 'factories' | 'factoryHooks' | 'archiveSession'>;

/** What approving answers: the factory, and each incoming address made, shown to the person once. */
export interface DraftApplied {
  factory: string;
  addresses: { name: string; address: string }[];
  /** What could not be made with the rest, with the reason (an address without Kestrel Connect, a signature to set). */
  notes: string[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class FactoryDrafts {
  /** Sessions that handed over a draft during their current turn. */
  private readonly handed = new Set<string>();
  private readonly approving = new Set<string>();

  constructor(
    private readonly rt: DraftsRt,
    private readonly book: FactoryDraftsBook,
    private readonly tool: (name: ToolName) => string,
    private readonly machine: () => string,
    private readonly zone: () => string = () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    private readonly now: () => number = Date.now,
  ) {}

  async list(): Promise<DraftRecord[]> {
    return draftsOf(await this.book.book());
  }

  private async record(session: string): Promise<DraftRecord | null> {
    return draftOf(await this.book.book(), session);
  }

  private write(r: DraftRecord): Promise<void> {
    return this.book.change((book, now) => ({ book: stampSet(book, { [draftKey(r.session)]: JSON.stringify({ ...r, at: now }) as FieldValue }, now), answer: undefined }));
  }

  /** The record, refused when there is none or it is over. */
  private async open(session: string): Promise<DraftRecord> {
    const r = await this.record(session);
    if (!r) throw new Refused('There is no such draft.');
    if (!draftIsOpen(r)) throw new Refused(r.state === 'applied' ? 'This draft was approved already.' : 'This draft was discarded.');
    return r;
  }

  /** The record of a draft whose session runs here, refused otherwise: a draft's action is never passed on again. */
  private async mine(session: string): Promise<DraftRecord> {
    const r = await this.open(session);
    if (r.machine !== this.machine()) throw new Refused('That draft\'s session is not on this computer.');
    return r;
  }

  /** Where a draft is held: here, on the computer its session runs on, or null for no draft (the funnel's `draft`). */
  async holder(session: string): Promise<{ here: true } | { here: false; machine: string } | null> {
    const r = await this.record(session);
    if (!r) return null;
    return r.machine === this.machine() ? { here: true } : { here: false, machine: r.machine };
  }

  /** A person's action on a draft whose session runs here (`factory.draft` on its holder). */
  async actHere(args: FactoryDraftArgs): Promise<unknown> {
    await this.mine(args.session);
    switch (args.action) {
      case 'approve': return this.approve(args.session);
      case 'revise': return this.revise(args.session, args.note);
      case 'again': return this.again(args.session);
      case 'discard': return this.discard(args.session);
      default: throw new Refused('That is not an action on a draft.');
    }
  }

  // ---- starting --------------------------------------------------------------------------------------------------------

  /** A new draft: its session starts at once with the request; answers its id. `factory`: the factory changed, or null. */
  async start(request: unknown, factory: unknown): Promise<{ session: string }> {
    if (typeof request !== 'string' || !request.trim()) throw new Refused('Say what the factory should do.');
    const text = request.trim();
    if (text.length > DRAFT_REQUEST_MAX) throw new Refused(`Say it in at most ${DRAFT_REQUEST_MAX.toLocaleString('en-US')} characters.`);
    if (holdsKey(text)) throw new Refused('That looks like it holds a secret (a key or a token). Say where the secret is kept instead.');
    if (factory === NEST_ID) throw new Refused(NEST_REFUSAL);
    const target = typeof factory === 'string' && factory ? await this.rt.factories.named(factory) : null;
    if (target?.builtIn) throw new Refused(NEST_REFUSAL);
    const who = await this.rt.whoDoesWhat.current();
    const runners = orchestratorsOf(who);
    const runner = nextRunner(runners, [], this.rt.availableAgents());
    if (!runner) throw new Refused(noDrafterReason(runners));
    const id = randomUUID();
    const at = this.now();
    await this.write({ session: id, machine: this.machine(), factory: target?.id ?? null, factoryName: target?.name ?? null, basedOn: target?.version ?? null, request: text, state: 'drafting', draft: null, working: true, note: null, applied: null, startedAt: at, at });
    try {
      await this.rt.start({ id, agent: runner.agent, projectId: null, prompt: draftTurnText(text, this.tool('factory_draft')), model: runner.model, effort: runner.effort, fast: runner.fast, permission: 'readonly', title: (target ? `Draft · Change ${target.name}` : 'Draft · New factory').slice(0, 60), purpose: DRAFTING_PURPOSE });
    } catch (error) {
      const r = await this.record(id);
      if (r) await this.write({ ...r, working: false, note: `The drafting session could not start: ${messageOf(error)}` });
      throw error;
    }
    return { session: id };
  }

  /** The block a drafting session is given (agents/instruction.ts), or null for any other session. */
  async blockFor(session: Pick<Session, 'id' | 'purpose'>): Promise<string[] | null> {
    if (session.purpose !== DRAFTING_PURPOSE) return null;
    const r = await this.record(session.id);
    const scopes = await this.rt.agentScopes();
    const roles = (await this.rt.factories.draftWorld(null, await this.rt.whoDoesWhat.current())).world.roles;
    const choosable = scopes.flatMap((s) => {
      const c = factoryProjectChoice(s.keys);
      return c.key ? [{ name: s.name, key: c.key }] : [];
    });
    const changing = r?.factory ? await this.rt.factories.factory(r.factory).then((whole) => ({ name: whole.name, read: factoryReadText(whole) }), () => null) : null;
    return draftingBlock({ tool: this.tool, changing, projects: choosable, noRemote: scopes.filter((s) => !factoryProjectChoice(s.keys).key).map((s) => s.name), roles, zone: this.zone(), otherFactories: (await this.rt.factories.own()).filter((f) => f.id !== r?.factory).map((f) => ({ name: f.name, projects: f.projects })) });
  }

  // ---- the hand-over ---------------------------------------------------------------------------------------------------

  /** `factory_draft`, from a session: only a drafting session's, checked whole before it replaces the previous draft. */
  async handOver(sessionId: string, purpose: Session['purpose'] | undefined, args: unknown): Promise<string> {
    if (purpose !== DRAFTING_PURPOSE) throw new Refused('factory_draft is only for a session drafting a factory from New factory or Change factory, which this session is not. To propose a factory here, use factory_propose.');
    const r = await this.record(sessionId);
    if (!r) throw new Refused('This drafting session has no draft record here.');
    if (!draftIsOpen(r)) throw new Refused(r.state === 'applied' ? 'The person approved this draft already: nothing more to hand over.' : 'The person discarded this draft.');
    const read = draftOfArgs(args);
    if (!read.ok) throw new Refused(`The draft was not accepted. ${read.problem} Fix it and hand over the whole draft again.`);
    const { target, world } = await this.rt.factories.draftWorld(r.factory, await this.rt.whoDoesWhat.current());
    const plan = draftPlan(read.draft, target, world, standInIds(), this.now());
    if (!plan.ok) throw new Refused(`The draft was not accepted. ${plan.problem} Fix it and hand over the whole draft again.`);
    await this.write({ ...r, draft: read.draft, note: null });
    this.handed.add(sessionId);
    return `Draft accepted: "${read.draft.title}". The person reviews it when your turn ends; end your turn now with a sentence or two on what you drafted${read.draft.leftOut ? ' and what you left out' : ''}.`;
  }

  // ---- turns -----------------------------------------------------------------------------------------------------------

  /** A session's turn ended (delegation's `onChildState`): true when it is a drafting session's, which this takes from here. */
  turnEnded(sessionId: string, failed: string | null): boolean {
    void this.ended(sessionId, failed).catch((error: unknown) => console.error('[kestrel] could not note a drafting turn\'s end', messageOf(error)));
    return false;
  }

  private async ended(sessionId: string, failed: string | null): Promise<void> {
    const r = await this.record(sessionId);
    if (!r || r.machine !== this.machine() || !draftIsOpen(r)) return;
    const handed = this.handed.delete(sessionId);
    const note = failed !== null ? `The agent could not go on: ${failed}` : handed ? null : NO_DRAFT_NOTE;
    await this.write({ ...r, working: false, note, state: r.draft ? 'ready' : 'drafting' });
  }

  /** Request changes: the person's note as the session's next turn; the review page stays where it is. */
  async revise(session: string, note: unknown): Promise<void> {
    if (typeof note !== 'string' || !note.trim()) throw new Refused('Say what the agent should change.');
    if (note.length > DRAFT_REQUEST_MAX) throw new Refused(`Say it in at most ${DRAFT_REQUEST_MAX.toLocaleString('en-US')} characters.`);
    const r = await this.mine(session);
    await this.rt.reply(session, reviseText(note.trim(), this.tool('factory_draft')));
    await this.write({ ...r, state: 'revising', working: true, note: null });
  }

  /** Ask again, after a turn that ended without a draft or failed. */
  async again(session: string): Promise<void> {
    const r = await this.mine(session);
    await this.rt.reply(session, againText(this.tool('factory_draft')));
    await this.write({ ...r, state: r.draft ? 'revising' : 'drafting', working: true, note: null });
  }

  /** Discard: the draft ends and its session is archived. */
  async discard(session: string): Promise<void> {
    const r = await this.mine(session);
    await this.write({ ...r, state: 'discarded', working: false });
    const refused = await this.rt.archiveSession(session, true, undefined, true).catch((error: unknown) => ({ reason: messageOf(error), output: '' }));
    if (refused) console.error('[kestrel] could not archive a discarded draft\'s session', session, refused.reason);
  }

  // ---- approving -------------------------------------------------------------------------------------------------------

  /** Approve: the whole draft applied in one transaction, checked again against the account as it is now. */
  async approve(session: string): Promise<DraftApplied> {
    if (this.approving.has(session)) throw new Refused('Kestrel is already applying this draft.');
    this.approving.add(session);
    try {
      return await this.apply(session);
    } finally {
      this.approving.delete(session);
    }
  }

  private async apply(session: string): Promise<DraftApplied> {
    const r = await this.mine(session);
    if (!r.draft) throw new Refused('There is no draft to approve yet.');
    if (r.working) throw new Refused('The agent is still working on this draft. Wait for its turn to end.');
    const { target, world } = await this.rt.factories.draftWorld(r.factory, await this.rt.whoDoesWhat.current()).catch((error: unknown) => {
      throw new Refused(`${r.factoryName ?? 'The factory'} is not there any more (${messageOf(error)}). Discard this draft.`);
    });
    const changed = target !== null && r.basedOn !== null && target.version !== r.basedOn;
    const plan = draftPlan(r.draft, target, world, realIds(), this.now());
    if (!plan.ok) throw new Refused(`${changed ? `${target!.name} changed since the draft was made, and the draft no longer applies: ` : 'The draft no longer applies: '}${plan.problem} Ask the agent again with Request changes.`);
    const { id } = await this.rt.factories.applyDraft(plan.plan);
    const made = await this.hooks(plan.plan);
    await this.write({ ...r, state: 'applied', applied: id, working: false, note: null });
    return { factory: id, ...made };
  }

  private async hooks(plan: DraftPlan): Promise<Pick<DraftApplied, 'addresses' | 'notes'>> {
    const addresses: DraftApplied['addresses'] = [];
    const notes: string[] = [];
    for (const h of plan.hooks) {
      if (!this.rt.factoryHooks) {
        notes.push(`The incoming address "${h.name}" was not made: incoming addresses need Kestrel Connect, which this copy of Kestrel does not use.`);
        continue;
      }
      try {
        const made = await this.rt.factoryHooks.create(plan.factoryId, { name: h.name, pin: h.pin, ...(h.collect ? { collect: h.collect } : {}), ...(h.dedupe ? { dedupe: h.dedupe } : {}) });
        addresses.push({ name: h.name, address: made.address });
        if (h.signature) notes.push(`"${h.name}" checks no signature yet: paste the sender's signing secret and the header ${h.signature} on Context & inputs.`);
      } catch (error) {
        notes.push(`The incoming address "${h.name}" was not made: ${messageOf(error)}`);
      }
    }
    return { addresses, notes };
  }
}

const realIds = () => ({ factory: () => randomUUID(), role: () => `r-${randomUUID()}`, agent: () => randomUUID(), workflow: () => randomUUID(), input: () => `in-${randomUUID().replace(/-/g, '').slice(0, 32)}` });
