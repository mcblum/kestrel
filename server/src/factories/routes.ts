import type { StoreCollectedSummary } from '@kestrel/agent-contract/shared/factory-store';
// The factories' book over HTTP (shared/account-factories.ts, factories/service.ts), in the style of the agents' book's
// routes, and its push: every window holds the view once, in the store's `factories` slice, filled from
// `{ type: 'factories', view }`. (Until the rename, /api/factories was the workflows'; they are /api/workflows now.)
//
//   GET    /api/factories                    the view: the factories, The Nest last, and the default marks
//   POST   /api/factories                    { name, purpose?, projects?, context?, foreman?, settings? } → { id }
//   GET    /api/factories/:id                one factory whole: its projects with who does each role, agents, workflows, runs
//   PATCH  /api/factories/:id                any of { name, purpose, projects, context, foreman, settings }
//   GET    /api/factories/:id/deletion       what deleting it takes with it, and why it cannot be deleted now, for the confirmation
//   DELETE /api/factories/:id                it, its agents and its workflows; refused while runs of it are under way
//   PUT    /api/factory-defaults             { project, factory }: a project's default factory (factory null: none marked)
//
// What comes into a factory (shared/factory-inputs.ts, workflows/inputs/), and what came in (shared/arrivals.ts):
//   GET    /api/factories/:id/inputs                 its inputs as words, each address as set or not set (never the
//                                                    address or a secret), what was dropped at each and refused lately
//   POST   /api/factories/:id/inputs                 { name, on?, pin?, spec } → the input: a schedule, tickets or pull requests
//   PUT    /api/factories/:id/inputs/:input          { name, on?, pin?, spec }: one changed; an address changes by its own route
//   PATCH  /api/factories/:id/inputs/:input          { on }: only its switch, on the input as it is now (an address too)
//   DELETE /api/factories/:id/inputs/:input          one removed; an address is removed from Kestrel Connect too
//   POST   /api/factories/:id/hooks                  { name, on?, pin?, signature?, dedupe?, signing? } → { input, address }:
//                                                    a new address, answered once
//   POST   /api/factories/:id/hooks/:input/rotate    → { input, address }: a new address, once; the old one stops working
//   PUT    /api/factories/:id/hooks/:input           { name?, on?, pin?, signature?, dedupe?, signing? }: left out unchanged,
//                                                    empty cleared
//   GET    /api/factories/:id/arrivals[/:before]     { arrivals, more }: a page of what came in, newest first, before `before`
//
// The user's hand on routing (factories/foreman.ts); each answers the arrival as it is now:
//   POST   /api/factories/:id/requests               { text }: a request typed to the factory, which goes to its foreman
//   POST   /api/factories/:id/start                  { project, workflow, text?, options? }: a workflow started by hand in a
//                                                    project, with answers to its options (a required one left out is
//                                                    asked for on the run's page)
//   POST   /api/factories/:id/arrivals/:arrival/answer  { project, workflow } | { text } | { decline }: an answer for the
//                                                    foreman on an arrival that needs the user
//   POST   /api/factories/:id/runs/:run/move         { project, workflow } → the new run: a misplaced run moved
//
// A factory drafted by an agent (factories/drafts.ts); the drafts themselves come with the pushed view (`drafts`):
//   POST   /api/factory-drafts                       { request, factory? } → { session }: its drafting session starts
//   POST   /api/factory-drafts/:session/approve      → { factory, addresses, notes }: applied in one transaction
//   POST   /api/factory-drafts/:session/revise       { note }: the note goes to the same session as its next turn
//   POST   /api/factory-drafts/:session/again        asked again after a turn that ended without a draft
//   POST   /api/factory-drafts/:session/discard      the draft ends and its session is archived
//
// The Nest is refused for every change, with the reason.
import type { WebSocketServer } from 'ws';
import type { FactoryDrafts } from './drafts.ts';
import { attachView } from '../agent-book/routes.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import type { InputPin } from '@kestrel/agent-contract/shared/factory-inputs';
import type { HookCounts } from '../workflows/inputs/hook.ts';
import type { FactoryHooks, HookOptions } from '../workflows/inputs/hooks-service.ts';
import type { InputNote } from '../workflows/inputs/sources.ts';
import { inputSummaryOf, type FactoriesService } from './service.ts';
import { arrivalAnswerOf, runMoveOf, type Foreman } from './foreman.ts';
import type { HeldFunnel } from '@kestrel/held';

/** What the user's hand on routing reaches (factories/foreman.ts). */
/** The foreman's routes: a request typed to the factory and a start by hand, and the funnel for what is held anywhere. */
export type ForemanApi = Pick<Foreman, 'fromYou' | 'startByHand'> & { perform: HeldFunnel['perform'] };

type Answer = { status: number; body: unknown } | null;

/** What the inputs' routes reach (workflows/inputs/): null hooks with fake data. */
export interface FactoryInputsApi {
  hooks: FactoryHooks | null;
  counts(factory: string, input: string): HookCounts;
  notes(factory: string): InputNote[];
  collected?(factory: string): Promise<StoreCollectedSummary[] | null>;
}

export const NO_HOOKS = 'Incoming addresses need Kestrel Connect, which this copy of Kestrel does not use.';
const secretOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const pinOf = (v: unknown): InputPin | null => {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.workflow !== 'string') return null;
  // Saved answers travel with the pin; checked against the workflow's options when the input is saved.
  const options = o.options && typeof o.options === 'object' && !Array.isArray(o.options) ? { options: o.options as InputPin['options'] } : {};
  return { workflow: o.workflow, project: typeof o.project === 'string' ? o.project : null, ...options };
};
/** An address's options as typed: a field left out is unchanged, an empty one is cleared. */
const hookOptionsOf = (b: Record<string, unknown>): HookOptions => ({
  ...(typeof b.name === 'string' ? { name: b.name } : {}),
  ...(typeof b.on === 'boolean' ? { on: b.on } : {}),
  ...('pin' in b ? { pin: pinOf(b.pin) } : {}),
  ...('collect' in b ? { collect: b.collect === null || typeof b.collect === 'string' ? b.collect : '' } : {}),
  ...('signature' in b ? { signature: secretOf(b.signature) } : {}),
  ...('dedupe' in b ? { dedupe: secretOf(b.dedupe) } : {}),
  ...('signing' in b ? { signing: secretOf(b.signing) } : {}),
});

async function inputsRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, service: FactoriesService, api: FactoryInputsApi | undefined): Promise<Answer> {
  const id = parts[2]!;
  const inputId = parts[4];
  if (parts[3] === 'inputs') {
    if (parts.length === 4 && method === 'GET') {
      const inputs = await service.inputs(id);
      const workflows = (await service.workflowsView()).workflows;
      const collected = inputs.some((input) => input.collect) ? await api?.collected?.(id) : undefined;
      const counts = new Map((collected ?? []).map((summary) => [JSON.stringify([summary.collection, summary.input]), summary]));
      return {
        status: 200,
        body: {
          inputs: inputs.map((i) => ({ ...inputSummaryOf(i, workflows), dropped: api?.counts(id, i.id).dropped ?? {}, ...(i.collect ? { collected: collected === null ? null : counts.get(JSON.stringify([i.collect, i.id])) ?? { count: 0, lastAt: null } } : {}) })),
          hooks: api?.hooks ? await api.hooks.state(id, { ask: true }) : [],
          refused: (api?.notes(id) ?? []).map((n) => ({ input: n.input, at: n.at, words: n.words })),
        },
      };
    }
    if (parts.length === 4 && method === 'POST') {
      const b = await body();
      if ((b.spec as { kind?: unknown } | undefined)?.kind === 'hook') throw new Refused('Make an address with its own route, which answers it once.');
      return { status: 201, body: await service.saveInput(id, null, b) };
    }
    if (parts.length !== 5 || !inputId) return null;
    const existing = (await service.inputs(id)).find((i) => i.id === inputId);
    if (method === 'PATCH') {
      // Only the switch: the input as it is now, nothing else read from the window or checked again.
      const b = await body();
      if (typeof b.on !== 'boolean') throw new Refused('Say whether the input is on.');
      // An address's switch is its input's too, so the same write serves it.
      return { status: 200, body: await service.setInputOn(id, inputId, b.on) };
    }
    if (method === 'PUT') {
      if (existing?.spec.kind === 'hook') throw new Refused('Change an address by its own route.');
      return { status: 200, body: await service.saveInput(id, inputId, await body()) };
    }
    if (method === 'DELETE') {
      if (existing?.spec.kind === 'hook') {
        if (!api?.hooks) throw new Refused(NO_HOOKS);
        return { status: 200, body: await api.hooks.remove(id, inputId) };
      }
      return { status: 200, body: await service.removeInput(id, inputId) };
    }
    return null;
  }
  if (parts[3] === 'hooks') {
    const hooks = api?.hooks;
    if (!hooks) throw new Refused(NO_HOOKS);
    const b = await body();
    if (parts.length === 4 && method === 'POST') {
      const name = typeof b.name === 'string' ? b.name : '';
      return { status: 201, body: await hooks.create(id, { ...hookOptionsOf(b), name }) };
    }
    if (!inputId) return null;
    if (parts.length === 6 && parts[5] === 'rotate' && method === 'POST') return { status: 200, body: await hooks.rotate(id, inputId) };
    if (parts.length === 5 && method === 'PUT') return { status: 200, body: await hooks.configure(id, inputId, hookOptionsOf(b)) };
  }
  return null;
}

/**
 * A factory's card templates (shared/factory-card-library.ts): the list, one saved or removed, and a preview of one
 * filled with sample data, drawn by the same rules a run's card is (`resolveCard`) and kept nowhere.
 */
async function cardsRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, service: FactoriesService): Promise<Answer> {
  const id = parts[2]!;
  const template = parts[4];
  if (parts.length === 4 && method === 'GET') return { status: 200, body: { cards: await service.cards(id) } };
  if (!template) return null;
  if (parts.length === 5 && method === 'PUT') return { status: 200, body: { cards: await service.setCard(id, template, (await body()).template) } };
  if (parts.length === 5 && method === 'DELETE') return { status: 200, body: { cards: await service.removeCard(id, template) } };
  if (parts.length === 6 && parts[5] === 'preview' && method === 'POST') {
    const b = await body();
    return { status: 200, body: await service.previewCard(id, template, b.template, b.data) };
  }
  return null;
}

export async function factoriesRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, service: FactoriesService, inputs?: FactoryInputsApi, foreman?: ForemanApi): Promise<Answer> {
  if (parts[1] === 'factory-defaults') {
    if (parts.length !== 2 || method !== 'PUT') return null;
    const b = await body();
    return { status: 200, body: await service.setDefault(b.project, b.factory ?? null) };
  }
  if (parts[1] !== 'factories') return null;
  const id = parts[2];
  if (parts.length === 2 && method === 'GET') return { status: 200, body: await service.view() };
  if (parts.length === 2 && method === 'POST') return { status: 201, body: await service.create(await body()) };
  if (!id) return null;
  if (parts.length === 3 && method === 'GET') return { status: 200, body: await service.factory(id) };
  if (parts.length === 3 && method === 'PATCH') return { status: 200, body: await service.change(id, await body()) };
  if (parts.length === 3 && method === 'DELETE') {
    // Its addresses go from Kestrel Connect first, once nothing refuses the deletion, so none is left registered.
    const d = await service.deletion(id);
    if (d.refusal) throw new Refused(d.refusal);
    await inputs?.hooks?.removeAll(id);
    return { status: 200, body: await service.delete(id) };
  }
  if (parts.length === 4 && parts[3] === 'deletion' && method === 'GET') return { status: 200, body: await service.deletion(id) };
  if (parts[3] === 'inputs' || parts[3] === 'hooks') return inputsRoute(parts, method, body, service, inputs);
  if (parts[3] === 'cards') return cardsRoute(parts, method, body, service);
  if (method === 'POST' && foreman) {
    const factory = await service.named(id);
    if (parts.length === 4 && parts[3] === 'requests') {
      const b = await body();
      if (typeof b.text !== 'string' || !b.text.trim()) throw new Refused('Say what you ask the factory for.');
      return { status: 201, body: await foreman.fromYou(factory.id, { text: b.text }) };
    }
    if (parts.length === 4 && parts[3] === 'start') {
      const b = await body();
      if (b.project === undefined || b.workflow === undefined) throw new Refused('Say the project and the workflow to start.');
      return { status: 201, body: await foreman.startByHand(factory.id, { text: b.text ?? '', project: b.project, workflow: b.workflow, options: b.options }) };
    }
    // An arrival and a run are answered and moved on the computer that holds them (Matt, 2026-12-20).
    if (parts.length === 6 && parts[3] === 'arrivals' && parts[5] === 'answer') return { status: 200, body: await foreman.perform('arrival.answer', arrivalAnswerOf(parts[4]!, await body())) };
    if (parts.length === 6 && parts[3] === 'runs' && parts[5] === 'move') return { status: 200, body: await foreman.perform('run.move', runMoveOf(parts[4]!, await body())) };
  }
  if (parts[3] === 'arrivals' && method === 'GET' && (parts.length === 4 || parts.length === 5)) {
    const before = parts[4] !== undefined ? Number(parts[4]) : null;
    if (before !== null && !Number.isFinite(before)) throw new Refused('Say the time to page back from as a number.');
    return { status: 200, body: await service.arrivals(id, before) };
  }
  return null;
}

/** The drafts' routes (factories/drafts.ts). */
/** A draft is started here; Approve, Request changes, Ask again and Discard go to the computer its session runs on. */
export async function factoryDraftsRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, drafts: Pick<FactoryDrafts, 'start'>, held: Pick<HeldFunnel, 'perform'>): Promise<Answer> {
  if (parts[1] !== 'factory-drafts' || method !== 'POST') return null;
  if (parts.length === 2) {
    const b = await body();
    return { status: 201, body: await drafts.start(b.request, b.factory ?? null) };
  }
  const session = parts[2];
  if (parts.length !== 4 || !session) return null;
  switch (parts[3]) {
    case 'approve': return { status: 200, body: await held.perform('factory.draft', { session, action: 'approve' }) };
    case 'revise': {
      const note = (await body()).note;
      if (typeof note !== 'string' || !note.trim()) throw new Refused('Say what the agent should change.');
      return { status: 200, body: (await held.perform('factory.draft', { session, action: 'revise', note: note.trim() }), { ok: true }) };
    }
    case 'again': return { status: 200, body: (await held.perform('factory.draft', { session, action: 'again' }), { ok: true }) };
    case 'discard': return { status: 200, body: (await held.perform('factory.draft', { session, action: 'discard' }), { ok: true }) };
    default: return null;
  }
}

/** The view pushed whole to every window when it changes, and to each window as it connects. */
export function attachFactories(sockets: WebSocketServer, service: FactoriesService): () => void {
  return attachView(sockets, { type: 'factories', what: 'the factories', view: () => service.view(), onChange: (listener) => service.onChange(listener) });
}
