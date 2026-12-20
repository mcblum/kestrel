// Factories in the one funnel (@kestrel/held; Matt, 2026-12-20): where a draft and an arrival are held, and what a
// draft's action, an answer for the foreman, a run's move, a start by hand and a request from another factory's run do on
// the computer that holds them. Routes, tools and cards reach these only through `held.perform`.
import { Refused } from '@kestrel/agent-contract/refused';
import type { HeldFunnel, Holder } from '@kestrel/held';
import type { FactoryDrafts } from './drafts.ts';
import type { Foreman } from './foreman.ts';
import type { FactoryRequests } from './requests.ts';

/** What the factory operations need on the computer that holds their item. */
export interface FactoryOpsDeps {
  drafts: Pick<FactoryDrafts, 'holder' | 'actHere'>;
  foreman: Pick<Foreman, 'holder' | 'answerHere' | 'moveHere' | 'startHere'>;
  requests: Pick<FactoryRequests, 'take'>;
}

/** The only definition: a page's route, a tool or another computer's request all reach these. */
export function registerFactoryOps(held: HeldFunnel, deps: FactoryOpsDeps): void {
  held
    .holdersOf('draft', (session): Promise<Holder | null> => deps.drafts.holder(session))
    .holdersOf('arrival', (id): Promise<Holder | null> => deps.foreman.holder(id))
    .handle('factory.draft', (args) => deps.drafts.actHere(args))
    .handle('arrival.answer', (args) => deps.foreman.answerHere(args))
    .handle('run.move', (args) => deps.foreman.moveHere(args))
    .handle('run.start', (args, from) => deps.foreman.startHere(args, from))
    // A request from a run on the asking computer: its reports go back to that computer, as the transport knows it.
    .handle('factory.request', (args, from) => {
      if (!from) throw new Refused('A request to another factory comes from a run on another computer of the account.');
      return deps.requests.take(args, from);
    });
}
