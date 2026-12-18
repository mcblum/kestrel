// What the pre-made steps (step-actions.ts) are given by the server: each part of Kestrel that already does the thing.
// A channel's address is read from Vault for the run's project; a ticket step's card is the ticket card, raised on the top
// of the lead's tree as a run's gate cards are, keeping the user's standing answers; a request note goes through the pull
// request host's own commands on the lead session's open request; the store is the factory's `FactoryStore`.
import { Refused } from '../refused.ts';
import { requestCardHome } from '../shared/request-cards.ts';
import type { Run } from '../shared/workflow-run.ts';
import type { Workspace } from '../workspace.ts';
import type { Suggestion } from '../shared/suggestions.ts';
import type { ChannelSecretRef, NotifyChannel } from '../shared/notify-channels.ts';
type HostKind = 'github' | 'gitlab';
import { commentOnPR, labelPR } from '../pull-requests/create.ts';
import { githubCommands } from '../pull-requests/github.ts';
import { gitlabCommands } from '../pull-requests/gitlab.ts';
import { TICKET_KIND } from '../suggestions/ticket-kind.ts';
import { fetchTransport, sendNotify, type NotifyTransport } from './notify-send.ts';
import { StepDenied, type StepDeps, type TicketCardState } from './step-actions.ts';

export interface StepHostDeps {
  ws: Workspace;
  channels(): Promise<readonly NotifyChannel[]>;
  /** A channel's Vault secret's value for a project (`channelSecretOf`), or undefined. */
  secret(channel: ChannelSecretRef, project: string | null): Promise<string | undefined>;
  raiseForStep(home: string, about: string, args: Record<string, unknown>): Promise<{ card: Suggestion } | { done: Suggestion } | { skipped: string }>;
  cardsIn(home: string): Promise<Suggestion[]>;
  /** The lead session's open request and its checkout, or null when none is open. */
  openRequest(sessionId: string): Promise<{ cwd: string; number: number; host: HostKind } | null>;
  transport?: NotifyTransport;
}

const noRequest = (name: string): string => `No pull request is open for this run's branch, so "${name}" has nothing to act on. Put an "open-draft" or "open-request" stage before it.`;

export function stepDeps(deps: StepHostDeps): StepDeps {
  const homeOf = async (run: Run): Promise<string> => {
    if (!run.lead) throw new Refused('A ticket step asks on a card, and this run has no lead session to show it in.');
    const state = await deps.ws.state();
    return requestCardHome(run.lead, state.links, state.workstreams, (id) => state.sessions.some((s) => s.id === id));
  };
  const request = async (run: Run): Promise<{ cwd: string; number: number; host: HostKind }> => {
    const name = run.at ? run.def.stages[run.at]?.name ?? run.at : 'This step';
    const open = run.lead ? await deps.openRequest(run.lead) : null;
    if (!open) throw new Refused(noRequest(name));
    return open;
  };
  return {
    now: () => Date.now(),
    notify: async (run, channel, text) => {
      const channels = await deps.channels();
      return sendNotify({ channels: () => channels, secret: deps.secret, transport: deps.transport ?? fetchTransport }, channel, text, { workflow: run.def.name, run: run.id, stage: run.at ?? '' }, run.project);
    },
    tickets: {
      async propose(run, stage, attempt, proposal) {
        const home = await homeOf(run);
        const args = { kind: TICKET_KIND, ...proposal, ...(proposal.change === 'create' ? {} : { key: proposal.ticket }), run: run.id, stage, attempt };
        const raised = await deps.raiseForStep(home, run.lead!, args);
        if ('skipped' in raised) {
          // "is already" there: the move has nothing to do, so the step has passed. Anything else is the user's standing no.
          if (/ is already /.test(raised.skipped)) return { done: raised.skipped.replace(/, so nothing was proposed\. Carry on\.$/, '.') };
          throw new StepDenied(raised.skipped);
        }
        if ('done' in raised) {
          if (raised.done.state !== 'answered') throw new StepDenied(raised.done.line ?? 'The ticket change was not made.');
          const key = typeof raised.done.payload.created === 'string' ? raised.done.payload.created : undefined;
          return { done: raised.done.line ?? 'Done', ...(key ? { key } : {}) };
        }
        return { card: `${home}|${raised.card.id}` };
      },
      async card(_run, ref): Promise<TicketCardState> {
        const cut = ref.indexOf('|');
        const card = (await deps.cardsIn(ref.slice(0, cut))).find((c) => c.id === ref.slice(cut + 1));
        if (!card) return { state: 'denied', line: 'The ticket card is gone, so nothing was changed.' };
        if (card.state === 'open' || card.working) return { state: 'open' };
        const line = card.line ?? '';
        if (card.state === 'answered') {
          const key = typeof card.payload.created === 'string' ? card.payload.created : undefined;
          return { state: 'answered', line: line || 'Done', ...(key ? { key } : {}) };
        }
        return { state: 'denied', line: line || 'The ticket change was declined.' };
      },
    },
    requests: {
      async comment(run, body) {
        const open = await request(run);
        await commentOnPR(open.cwd, open.number, body, { commands: open.host === 'gitlab' ? gitlabCommands : githubCommands });
        return `Commented on the pull request (#${open.number})`;
      },
      async label(run, label) {
        const open = await request(run);
        await labelPR(open.cwd, open.number, label, { commands: open.host === 'gitlab' ? gitlabCommands : githubCommands });
        return `Labelled the pull request (#${open.number}) “${label}”`;
      },
    },
    store: {
      write: async (factory, collection, id, fields, writer) => void (await deps.ws.factoryStore.put(factory, collection, id, fields, writer)),
      read: async (factory, collection, id) => (await deps.ws.factoryStore.get(factory, collection, id))?.fields ?? null,
    },
  };
}
