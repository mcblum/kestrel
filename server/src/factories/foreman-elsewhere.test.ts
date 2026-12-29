// A factory's foreman and the runs of its workflows, answered, moved, started and reported from another computer of the
// account.
import { describe, expect, it } from 'vitest';
import { linkComputers } from './test-link.ts';
import { sessionTickets } from '../tickets/session.ts';
import { fakeTicketSource } from '../tickets/sources/fake.ts';
import { TicketStore } from '../tickets/store.ts';
import { syncTickets } from '../tickets/sync.ts';
import type { Run } from '@kestrel/agent-contract/workflows';
import { factoriesRoute } from './routes.ts';
import { foremanTests, quiet, DESKTOP, oneStage, type ToolText, world, route } from './foreman-test-support.ts';

foremanTests();

describe("a factory's foreman", () => {
  // Matt, 2026-12-20: no operation is only for the computer that holds the item. An answer on an arrival another
  // computer took, a move of its run and a workflow started by hand that runs only elsewhere go through the funnel
  // (`arrival.answer`, `run.move`, `run.start`) to that computer, which refuses what it does not hold.
  describe('from another computer of the account', () => {
    async function pair() {
      const desk = await world();
      const other = await world();
      const link = linkComputers({ runtime: desk.runtime, id: 'desk-a', name: 'Desk A' }, { runtime: other.runtime, id: 'desk-b', name: 'Desk B' });
      /** An arrival record as it reaches the other computer. */
      const travel = async (id: string) => {
        const a = await desk.arrival(id);
        await other.workspace.arrivals.change(a.id, () => ({ write: a, answer: undefined }));
      };
      const asked = () => link.asked.map(({ to, op, args }) => ({ to, op, args }));
      /** The account's factories and workflows as they reach the other computer: the same ids, kept in its own books. */
      const sync = async () => {
        for (const book of ['factories', 'workflows', 'agents'] as const) await other.workspace[book].saveBook(await desk.workspace[book].book(), await other.workspace[book].book());
      };
      return { desk, other, link, travel, asked, sync };
    }
    /** What the page sends: the route's own body, through the factories route as the window calls it. */
    const answer = (w: Awaited<ReturnType<typeof world>>, id: string, body: Record<string, unknown>) =>
      factoriesRoute(['api', 'factories', w.factory, 'arrivals', id, 'answer'], 'POST', async () => body, w.runtime.factories, undefined,
        { fromYou: (f, b) => w.runtime.foreman.fromYou(f, b), startByHand: (f, b) => w.runtime.foreman.startByHand(f, b), perform: (op, args, opts) => w.runtime.held.perform(op, args, opts) });

    it('answers an arrival the other computer took, done there', async () => {
      const { desk, other, travel, asked } = await pair();
      desk.foreman((turn) => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which project?' }));
      const id = await desk.arrive('Build the new app');
      await quiet(async () => (await desk.arrival(id)).decision === 'asked', 'asked');
      await travel(id);
      await answer(other, id, { project: 'Desktop', workflow: 'Feature' });
      expect(asked()).toEqual([{ to: 'desk-a', op: 'arrival.answer', args: { arrival: id, project: 'Desktop', workflow: 'Feature' } }]);
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended on the computer that took it');
      expect(await desk.arrival(id)).toMatchObject({ decision: 'routed', by: 'you' });
      expect(await other.runs()).toEqual([]);
      // The computer asked never passes it on again.
      await expect(other.runtime.held.receive('arrival.answer', { arrival: id, decline: true }, 'desk-a')).rejects.toThrow('not on this computer');
    });

    it('declines an arrival the other computer took, done there', async () => {
      const { desk, other, travel } = await pair();
      desk.foreman((turn) => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which project?' }));
      const id = await desk.arrive('Something unclear');
      await quiet(async () => (await desk.arrival(id)).decision === 'asked', 'asked');
      await travel(id);
      await answer(other, id, { decline: 'Not for us.' });
      expect(await desk.arrival(id)).toMatchObject({ decision: 'declined', by: 'you', reason: 'Not for us.' });
    });

    it('moves a run of the other computer, done there', async () => {
      const { desk, other, travel, asked } = await pair();
      await desk.runtime.workflows.save(null, { name: 'Ask first', project: 'all', start: 'ask', stages: { ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } }, limits: { stages: 5, minutes: 60 } }, desk.factory);
      desk.foreman((turn) => route(turn, [{ project: 'Desktop', workflow: 'Ask first' }]));
      const id = await desk.arrive('The phone crashes on launch');
      await quiet(async () => (await desk.runs()).length === 1, 'started');
      const [first] = await desk.runs();
      await travel(id);
      await other.workspace.runs.put(first!);
      const moved = await other.runtime.held.perform('run.move', { run: first!.id, project: 'iOS', workflow: 'iOS release' }) as Run;
      expect(asked()).toEqual([{ to: 'desk-a', op: 'run.move', args: { run: first!.id, project: 'iOS', workflow: 'iOS release' } }]);
      expect(moved).toMatchObject({ project: desk.ios.id, input: { arrival: id, movedFrom: first!.id } });
      await quiet(async () => (await desk.runs()).find((r) => r.id === moved.id)?.state === 'ended', 'the moved run ended');
    });

    it('starts by hand a workflow that runs only on the other computer, there', async () => {
      const { desk, other, asked, sync } = await pair();
      await desk.runtime.workflows.save(null, { ...oneStage('Desk build'), on: ['Desk A'] }, desk.factory);
      await sync();
      const a = await other.runtime.foreman.startByHand(desk.factory, { project: 'Desktop', workflow: 'Desk build', text: 'Build it' });
      expect(asked()).toEqual([{ to: 'desk-a', op: 'run.start', args: { factory: desk.factory, workflow: 'Desk build', project: 'Desktop', text: 'Build it' } }]);
      expect(a).toMatchObject({ decision: 'routed', by: 'you', machine: 'desk-a' });
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended where the workflow runs');
      expect(await other.runs()).toEqual([]);
      // The computer asked refuses a workflow that does not run there.
      await expect(other.runtime.held.receive('run.start', { factory: desk.factory, workflow: 'Desk build', project: 'Desktop' }, 'desk-a')).rejects.toThrow('That workflow does not run on this computer.');
    });

    /**
     * A session on the other computer that starts `workflow` with workflow_start on its first turn: what the tool
     * answered, and the texts of its later turns (what it is told, which wakes it as a local lead is woken).
     */
    async function leadOn(w: Awaited<ReturnType<typeof world>>, agent: 'claude' | 'codex' | 'opencode', workflow: string) {
      const told: string[] = [];
      let started: ToolText | null = null;
      w[agent].script = async (turn) => {
        if (!started) started = (await turn.options.tools.workflowStart({ workflow, text: 'Build it' })) as ToolText;
        else told.push(turn.text);
      };
      const session = await w.runtime.start({ agent, projectId: w.desktop.id, prompt: 'Build it', permission: 'auto', byUser: true });
      await quiet(() => started !== null, 'started');
      return { session, told, started: () => started! };
    }
    const deskGate = { name: 'Desk gate', project: 'all', start: 'ask', on: ['Desk A'], limits: { stages: 5, minutes: 60 },
      stages: { ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'build', when: 'Yes' }] }, build: { does: { role: 'build' }, prompt: 'Build what came in.', to: [{ stage: 'end' }] } } };
    const gateCards = async (w: Awaited<ReturnType<typeof world>>, session: string, run: string) =>
      (await w.runtime.suggestions.cardsIn(session)).filter((c) => c.kind === 'factory-gate' && c.payload.runId === run);

    // Matt, 2026-12-20: the session that asked leads the run on the other computer exactly as one started here.
    it('starts with workflow_start a workflow that runs only on the other computer, which reports its end to the session, for all three agents', async () => {
      for (const agent of ['claude', 'codex', 'opencode'] as const) {
        const { desk, other, asked, sync } = await pair();
        await desk.runtime.workflows.save(null, { ...oneStage('Desk build'), on: ['Desk A'] }, desk.factory);
        await sync();
        // The other computer's Build stage would be codex: only its first turn starts the run.
        const lead = await leadOn(other, agent, 'Desk build');
        expect(lead.started().text).toMatch(/^Started run .+ of "Desk build" \(version 1\) on Desk A, a computer it runs on\. You lead it as a run started here/);
        await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended where the workflow runs');
        const [run] = await desk.runs();
        expect(run!.input).toMatchObject({ kind: 'session', session: lead.session.id, leadOn: 'desk-b' });
        expect(asked()[0]).toEqual({ to: 'desk-a', op: 'run.start', args: { factory: desk.factory, workflow: 'Desk build', project: DESKTOP, text: 'Build it', lead: { session: lead.session.id, title: expect.any(String) } } });
        await quiet(() => lead.told.length > 0, 'the lead was told');
        expect(lead.told[0]).toContain(`The run "Desk build" (${run!.id}) finished.`);
        // As a local lead's: the run's cards taken down at its end, then the report.
        expect(asked().filter((a) => a.op === 'run.lead').map(({ to, args }) => [to, args.session, args.run, args.event])).toEqual([['desk-b', lead.session.id, run!.id, 'close'], ['desk-b', lead.session.id, run!.id, 'tell']]);
        expect(await other.runs()).toEqual([]);
        expect((await desk.workspace.elsewhere()).leadOutbox ?? []).toEqual([]);
      }
    });

    it('shows the run\'s gate in the lead\'s conversation on the other computer, takes its answer there, and reports the end', async () => {
      const { desk, other, sync } = await pair();
      await desk.runtime.workflows.save(null, deskGate, desk.factory);
      await sync();
      const lead = await leadOn(other, 'claude', 'Desk gate');
      await quiet(async () => (await desk.runs())[0]?.state === 'waiting', 'waiting at the gate');
      const [run] = await desk.runs();
      await quiet(async () => (await gateCards(other, lead.session.id, run!.id)).length === 1, 'the gate card shown to the lead');
      expect((await gateCards(other, lead.session.id, run!.id))[0]).toMatchObject({ state: 'open', payload: { stage: 'ask', question: 'Go on?' } });
      // The account's runs as they reach the lead's computer, which answers through run.control.
      await other.workspace.runs.saveBook(await desk.workspace.runs.book(), await other.workspace.runs.book());
      await other.runtime.controlRun(run!.id, { type: 'answer', stage: 'ask', to: 'build' });
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended');
      await quiet(() => lead.told.length > 0, 'the lead was told');
      expect(lead.told[0]).toContain(`The run "Desk gate" (${run!.id}) finished.`);
      expect((await gateCards(other, lead.session.id, run!.id)).every((c) => c.state !== 'open')).toBe(true);
    });

    // A ticket step's card, on a run led from another computer: shown in the lead's conversation there, answered there
    // (the tracker changed from there, as a local lead's card does), the run moving on here, the card taken down after.
    it('shows a ticket step\'s card in the lead\'s conversation on the other computer, takes its answer there, and the run moves on', async () => {
      const { desk, other, asked, sync } = await pair();
      // The lead's computer has a Jira tracker (the sample tracker under Jira's name).
      const store = new TicketStore({ settings: { on: true, off: [], show: 'page' as const } });
      const jira = { ...fakeTicketSource(() => Date.now()), kind: 'jira', name: 'Jira' };
      const tickets = syncTickets(async () => [jira], store, () => true, () => Date.now(), false);
      other.runtime.useTickets(sessionTickets({ store, sync: { read: tickets.read, sourceOf: tickets.sourceOf, sourcesOn: tickets.sourcesOn }, workstreams: async () => [], liveSessions: async () => new Set((await other.workspace.state()).sessions.map((x) => x.id)), tag: async () => undefined, untag: async () => undefined }));
      await desk.runtime.workflows.save(null, { name: 'Desk ticket', project: 'all', start: 'make', on: ['Desk A'], limits: { stages: 5, minutes: 60 },
        stages: { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'What was found.', to: [{ stage: 'ask' }] }, ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } } }, desk.factory);
      await sync();
      const lead = await leadOn(other, 'claude', 'Desk ticket');
      const ticketCards = async () => (await other.runtime.suggestions.cardsIn(lead.session.id)).filter((c) => c.kind === 'ticket');
      await quiet(async () => (await ticketCards()).length === 1, 'the ticket card shown to the lead');
      const [run] = await desk.runs();
      const [card] = await ticketCards();
      expect(card).toMatchObject({ state: 'open', title: 'Create a ticket in PLAT?', payload: { run: run!.id, stage: 'make', runOn: 'desk-a' } });
      expect((await desk.runs())[0]).toMatchObject({ state: 'waiting', at: 'make' });
      // Nothing of the card is in the run computer's own conversations.
      expect(asked().some((a) => a.op === 'run.lead' && a.args.kind === 'ticket')).toBe(true);
      // The account's runs as they reach the lead's computer; Allow there creates the ticket and answers the run.
      await other.workspace.runs.saveBook(await desk.workspace.runs.book(), await other.workspace.runs.book());
      expect(await other.runtime.suggestions.answer(lead.session.id, card!.id, 'allow')).toMatchObject({ state: 'answered', line: 'Created PLAT-900' });
      await quiet(async () => (await desk.runs())[0]?.at === 'ask', 'the run moved on to its gate');
      expect(asked().filter((a) => a.op === 'run.ticket')).toEqual([{ to: 'desk-a', op: 'run.ticket', args: expect.objectContaining({ run: run!.id, attempt: card!.payload.attempt, state: 'answered', line: 'Created PLAT-900' }) }]);
      expect((await desk.runs())[0]!.history.find((h) => h.stage === 'make')).toMatchObject({ outcome: 'passed', summary: expect.stringContaining('Created PLAT-900') });
      await desk.runtime.workflowRunner.control(run!.id, { type: 'answer', stage: 'ask', to: 'end' });
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended');
      await quiet(() => lead.told.length > 0, 'the lead was told');
      expect((await ticketCards())[0]).toMatchObject({ state: 'answered' });
      expect((await desk.workspace.elsewhere()).leadOutbox ?? []).toEqual([]);
      expect((await other.workspace.elsewhere()).ticketOutbox ?? []).toEqual([]);
    });

    it('takes down the lead\'s ticket card on the other computer when the run is skipped past the step', async () => {
      const { desk, other, sync } = await pair();
      const store = new TicketStore({ settings: { on: true, off: [], show: 'page' as const } });
      const jira = { ...fakeTicketSource(() => Date.now()), kind: 'jira', name: 'Jira' };
      const tickets = syncTickets(async () => [jira], store, () => true, () => Date.now(), false);
      other.runtime.useTickets(sessionTickets({ store, sync: { read: tickets.read, sourceOf: tickets.sourceOf, sourcesOn: tickets.sourcesOn }, workstreams: async () => [], liveSessions: async () => new Set((await other.workspace.state()).sessions.map((x) => x.id)), tag: async () => undefined, untag: async () => undefined }));
      await desk.runtime.workflows.save(null, { name: 'Desk ticket', project: 'all', start: 'make', on: ['Desk A'], limits: { stages: 5, minutes: 60 },
        stages: { make: { does: { action: 'create-ticket', source: 'jira', in: 'PLAT', title: 'Follow up' }, prompt: 'What was found.', to: [{ stage: 'ask' }] }, ask: { does: { gate: true }, prompt: 'Go on?', to: [{ stage: 'end', when: 'Yes' }] } } }, desk.factory);
      await sync();
      const lead = await leadOn(other, 'codex', 'Desk ticket');
      const ticketCards = async () => (await other.runtime.suggestions.cardsIn(lead.session.id)).filter((c) => c.kind === 'ticket');
      await quiet(async () => (await ticketCards()).length === 1, 'the ticket card shown to the lead');
      const [run] = await desk.runs();
      await desk.runtime.workflowRunner.control(run!.id, { type: 'skip' });
      await quiet(async () => (await ticketCards())[0]?.state === 'expired', 'the card taken down');
      expect(store.ticket('fake:PLAT-900')).toBeUndefined();
    });

    it('keeps the end report for a lead whose computer is offline, and gives it once when that computer is back', async () => {
      const { desk, other, link, sync } = await pair();
      await desk.runtime.workflows.save(null, deskGate, desk.factory);
      await sync();
      const lead = await leadOn(other, 'opencode', 'Desk gate');
      await quiet(async () => (await desk.runs())[0]?.state === 'waiting', 'waiting at the gate');
      const [run] = await desk.runs();
      await quiet(async () => (await gateCards(other, lead.session.id, run!.id)).length === 1, 'the gate card shown to the lead');
      link.offline.add('desk-b');
      await desk.runtime.workflowRunner.control(run!.id, { type: 'answer', stage: 'ask', to: 'build' });
      await quiet(async () => (await desk.runs())[0]?.state === 'ended', 'the run ended');
      await desk.runtime.runLeads.settled();
      // Held, in order: the gate's card taken down, then the end report. Nothing reached the lead.
      const held = (await desk.workspace.elsewhere()).leadOutbox ?? [];
      expect(held.map((e) => [e.machine, e.args.event])).toEqual(expect.arrayContaining([['desk-b', 'tell']]));
      expect(held.at(-1)!.args).toMatchObject({ event: 'tell', session: lead.session.id, run: run!.id });
      expect(await desk.runtime.runLeads.heldFor('desk-b')).toBe(true);
      expect(lead.told).toEqual([]);
      // Back: what was held goes, under the same keys, and is carried out once even when sent again.
      link.offline.delete('desk-b');
      await desk.runtime.runLeads.flush();
      await quiet(() => lead.told.length > 0, 'the lead was told');
      expect(lead.told[0]).toContain(`The run "Desk gate" (${run!.id}) finished.`);
      expect((await desk.workspace.elsewhere()).leadOutbox ?? []).toEqual([]);
      expect((await gateCards(other, lead.session.id, run!.id)).every((c) => c.state !== 'open')).toBe(true);
      expect(await other.runtime.held.receive('run.lead', held.at(-1)!.args, 'desk-a')).toEqual({ done: true, already: true });
      await quiet(async () => true, 'settled');
      expect(lead.told).toHaveLength(1);
    });

    it('says so when the other computer cannot be reached, and nothing changes', async () => {
      const { desk, other, link, travel } = await pair();
      desk.foreman((turn) => turn.options.tools.foremanRoute({ action: 'ask', question: 'Which project?' }));
      const id = await desk.arrive('Build the new app');
      await quiet(async () => (await desk.arrival(id)).decision === 'asked', 'asked');
      await travel(id);
      link.offline.add('desk-a');
      await expect(answer(other, id, { decline: true })).rejects.toThrow('Desk A is offline.');
      expect((await desk.arrival(id)).decision).toBe('asked');
    });
  });
});
