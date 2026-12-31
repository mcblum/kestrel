// What the pre-made steps (step-actions.ts) are given by the server: each part of Kestrel that already does the thing.
// A channel's address is read from Vault for the run's project; a ticket step's card is the ticket card, raised on the top
// of the lead's tree as a run's gate cards are, keeping the user's standing answers; a request note goes through the pull
// request host's own commands on the lead session's open request; the store is the factory's `FactoryStore`.
import { Refused } from '@kestrel/agent-contract/core';
import { artifactOpenUrl } from '@kestrel/agent-contract/artifacts';
import { requestCardHome } from '@kestrel/code-review';
import { FOLLOWUP_STEP_ITEMS_MAX, type Run } from '@kestrel/agent-contract/workflows';
import { bookWithKept, reportedItems } from '../followups/from-run.ts';
import type { LastSaved } from '../artifacts/workflow-artifacts.ts';
import type { Workspace } from '../workspace.ts';
import type { Suggestion } from '@kestrel/agent-contract/core';
import type { Ticket } from '@kestrel/agent-contract/tickets';
import type { ChannelSecretRef, NotifyChannel } from '@kestrel/agent-contract/factories';
type HostKind = 'github' | 'gitlab';
import { commentOnPR, labelPR } from '../pull-requests/create.ts';
import { githubCommands } from '../pull-requests/github.ts';
import { gitlabCommands } from '../pull-requests/gitlab.ts';
import { TICKET_KIND, visitOfAttempt, type StepPresses } from '../suggestions/ticket-kind.ts';
import { fetchTransport, sendNotify, type NotifyTransport } from './notify-send.ts';
import { NOT_AGAIN, NotSentYet, StepDenied, type StepDeps, type TicketCardState } from './step-actions.ts';

export interface StepHostDeps {
  ws: Workspace;
  channels(): Promise<readonly NotifyChannel[]>;
  /** A channel's Vault secret's value for a project (`channelSecretOf`), or undefined. */
  secret(channel: ChannelSecretRef, project: string | null): Promise<string | undefined>;
  raiseForStep(home: string, about: string, args: Record<string, unknown>): Promise<{ card: Suggestion } | { done: Suggestion } | { skipped: string }>;
  cardsIn(home: string): Promise<Suggestion[]>;
  /** The lead session's open request and its checkout, or null when none is open. */
  openRequest(sessionId: string): Promise<{ cwd: string; number: number; host: HostKind } | null>;
  /** Whether a project is kept off Kestrel Connect. */
  projectKeptOff?(project: string | null): boolean;
  transport?: NotifyTransport;
  /** The artifact version a stage of a run saved last, and whether other computers can open it, or null (artifacts/workflow-artifacts.ts `lastSaved`). */
  lastSaved?(run: Run, stage: string, since?: number): Promise<LastSaved | null>;
  /** Kestrel Connect's page that opens Kestrel (`openPage`), or null when it has none. Throws a Refused when signed out. */
  openPage?(): Promise<string | null>;
  /** The tickets Kestrel holds by key, and holding one again (tickets/session.ts `held`, `remember`). */
  held?(key: string): Ticket | undefined;
  remember?(ticket: Ticket): Promise<void>;
  /** The Allows on step cards under way and what they did, shared with the ticket kind (suggestions/ticket-kind.ts). */
  presses?: StepPresses;
  /**
   * A run led from another computer (workflows/run-lead.ts): its lead there, null for one led here. Its ticket card is
   * raised there (`raiseAway`, as `run.lead`) and read from the answer that computer sent back (`awayState`).
   */
  leadAway?(run: Run): { session: string; machine: string } | null;
  raiseAway?(away: { session: string; machine: string }, run: Run, args: Record<string, unknown>): Promise<void>;
  awayState?(run: string, attempt: string): Promise<TicketCardState>;
}

/** A ticket card on the lead's computer, as a step keeps it (`StepRecord.card`): the try it was raised for. */
const AWAY = 'lead:';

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
  /** A card of an earlier try of this visit that was answered (so the tracker changed), as kept in the conversation. */
  const answeredInVisit = async (home: string, run: string, stage: string, visit: string): Promise<{ line: string; key?: string } | undefined> => {
    const card = (await deps.cardsIn(home)).find((c) => c.kind === TICKET_KIND && c.state === 'answered' && c.payload.run === run && c.payload.stage === stage &&
      typeof c.payload.attempt === 'string' && visitOfAttempt(c.payload.attempt) === visit);
    if (!card) return undefined;
    const key = typeof card.payload.created === 'string' ? card.payload.created : undefined;
    return { line: card.line ?? 'Done', ...(key ? { key } : {}) };
  };
  return {
    now: () => Date.now(),
    current: (id) => deps.ws.runs.get(id),
    notify: async (run, channel, text, pager, { still, step }) => {
      const channels = await deps.channels();
      await still();
      const secret: typeof deps.secret = async (of, project) => {
        const value = await deps.secret(of, project);
        await still();
        return value;
      };
      return sendNotify({ channels: () => channels, secret, transport: deps.transport ?? fetchTransport }, channel, text, { workflow: run.def.name, run: run.id, stage: run.at ?? '', ...(step ? { step } : {}) }, run.project, pager);
    },
    tickets: {
      async propose(run, stage, attempt, proposal) {
        const away = deps.leadAway?.(run);
        if (away && deps.raiseAway) {
          // Shown in the lead's conversation there, which takes what an earlier try changed and any standing answer.
          await deps.raiseAway(away, run, { ...proposal, ...(proposal.change === 'create' ? {} : { key: proposal.ticket }), run: run.id, stage, attempt });
          return { card: `${AWAY}${attempt}` };
        }
        const home = await homeOf(run);
        // An Allow on an earlier try's card of this visit may still be changing the tracker (Try again was pressed
        // meanwhile): this run steps aside, never holding up the other runs' steps, and the Allow's end wakes it
        // (`stepAnswered`). Once it changed the tracker, what it did is taken rather than asked or changed again.
        if (deps.presses?.busy(run.id, stage)) return { pending: true };
        const visit = visitOfAttempt(attempt);
        const earlier = deps.presses?.landed(run.id, visit) ?? (await answeredInVisit(home, run.id, stage, visit));
        if (earlier) return { done: `${earlier.line} ${NOT_AGAIN}`, ...(earlier.key ? { key: earlier.key } : {}) };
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
      ...(deps.held ? { held: deps.held } : {}),
      ...(deps.remember ? { remember: deps.remember } : {}),
      async card(run, ref): Promise<TicketCardState> {
        if (ref.startsWith(AWAY)) return deps.awayState ? deps.awayState(run.id, ref.slice(AWAY.length)) : { state: 'open' };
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
      async comment(run, body, still) {
        const open = await request(run);
        await still();
        await commentOnPR(open.cwd, open.number, body, { commands: open.host === 'gitlab' ? gitlabCommands : githubCommands });
        return `Commented on the pull request (#${open.number})`;
      },
      async label(run, label, still) {
        const open = await request(run);
        await still();
        await labelPR(open.cwd, open.number, label, { commands: open.host === 'gitlab' ? gitlabCommands : githubCommands });
        return `Labelled the pull request (#${open.number}) “${label}”`;
      },
    },
    store: {
      write: async (factory, collection, id, fields, writer) => void (await deps.ws.factoryStore.put(factory, collection, id, fields, writer)),
      read: async (factory, collection, id) => (await deps.ws.factoryStore.get(factory, collection, id))?.fields ?? null,
    },
    artifactUrl: async (run, stage, since) => {
      const name = run.def.stages[stage]?.name ?? stage;
      const saved = (await deps.lastSaved?.(run, stage, ...(since === undefined ? [] : [since]))) ?? null;
      if (!saved) throw new Refused(`"${name}" has no artifact saved in this ${since === undefined ? 'run' : 'visit'}, so there is nothing for {{${since === undefined ? stage : 'this'}.artifactUrl}} to open. Have that stage save one with artifact_save.`);
      const why = saved.keptOff ?? (saved.sent.state === 'refused' ? saved.sent.reason : null);
      if (why) throw new Refused(`“${saved.name}” cannot be opened from a link: it is only on this computer (${why}).`);
      const page = (await deps.openPage?.()) ?? null;
      if (!page) throw new Refused(`This Kestrel Connect has no page that opens Kestrel yet, so {{${stage}.artifactUrl}} cannot be made. Update the service, or take the link out of the text.`);
      if (saved.sent.state === 'pending') throw new NotSentYet(`“${saved.name}” has not reached Kestrel Connect yet, so a link to it would open nothing on another computer.`);
      return artifactOpenUrl(page, saved);
    },
    followup: async (run, factory, { key, title, collection }) => {
      const items = reportedItems(collection, await deps.ws.factoryStore.list(factory, collection, { limit: FOLLOWUP_STEP_ITEMS_MAX + 1 }));
      // The account's view: a session archived on another computer frees its item as one here does.
      const archived = new Set((await deps.ws.view()).archived.sessions.map((s) => s.id));
      return deps.ws.followups.change((book, now) => bookWithKept(book, { factory, key, title, project: run.project, workflow: run.def.name, items, isArchived: (id) => archived.has(id), ...(deps.projectKeptOff ? { staysHere: deps.projectKeptOff } : {}) }, now));
    },
  };
}
