import { childLinkOf, isWorkflowLink } from '@kestrel/agent-contract/tree';
import { noteText } from '@kestrel/agent-contract/shared/notes';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hostPlatform, stageScript } from '@kestrel/agent-host/host';
import { COMMAND_INPUT_ENV } from '@kestrel/agent-contract/shared/workflow-command-input';
import { resolveSecrets } from '@kestrel/agent-contract/shared/command-secrets';
// What the workflow runner asks of the rest of Kestrel (workflows/runner.ts `WorkflowHost`), carried out by the functions
// the rest already uses: a stage's session is the delegation's `startStage`, a turn is the runtime's `reply`, a command is
// a project script's run, a gate is a card raised on the top of the lead's tree as a design or verify card is.
import { existsSync } from 'node:fs';
import { MAIN_CHECKOUT } from '../shared/working-tree.ts';
import { workingTreeIn } from '../working-tree.ts';
import { folderOf } from '@kestrel/agent-contract/shared/project-folders';
import { commandScratch } from './command-files.ts';
import { runScript } from '../project-scripts/run.ts';
import { Refused } from '@kestrel/agent-contract/refused';
import type { SessionRuntime } from '../runtime.ts';
import { requestCardHome } from '../shared/request-cards.ts';
import { TICKET_KIND } from '../suggestions/ticket-kind.ts';
import { ticketCardStand } from './step-actions.ts';
import { STEP_CARD_GONE } from '@kestrel/agent-contract/shared/workflow-steps';
import { kindOf } from '@kestrel/agent-contract/shared/roles';
import type { Run } from '@kestrel/agent-contract/shared/workflow-run';
import { isSessionStage } from '@kestrel/agent-contract/shared/workflow';
import type { Workspace } from '../workspace.ts';
import { asGatePayload, GATE_KIND, cardAsksNow } from '../shared/workflow-gates.ts';
import { gatePayloadOf, optionsPayloadOf } from '../shared/workflow-gates.ts';
import { openOwnCard } from '../runtime/events.ts';
import { asCardPayload, CARD_KIND, decisionPayloadOf, factoryCardAsksNow, reportPayloadOf } from '@kestrel/agent-contract/shared/factory-card-payload';
import { stageAsk } from '../shared/stage-asks.ts';
import { checksDesigns } from '@kestrel/agent-contract/shared/who-does-what';
import { type VerifyResult } from '@kestrel/agent-contract/shared/verify-report';
import { finishScheduledWorkspace } from './scheduled-workspace.ts';
import type { WorkflowHost } from './runner.ts';

export function kestrelWorkflowHost(rt: SessionRuntime, ws: Workspace, machine: () => string, dataDir: string): WorkflowHost {
  /** Where a run's gate cards are shown: the top of the lead's tree, by the rule the design and verify cards use. */
  const homeOf = async (run: Run): Promise<string | null> => {
    if (!run.lead) return null;
    const state = await ws.state();
    return requestCardHome(run.lead, state.links, state.workstreams, (id) => state.sessions.some((s) => s.id === id));
  };
  /** A run's open gate and options cards, taken down with a line. */
  const closeOpen = async (run: Run, line: string): Promise<void> => {
    const home = await homeOf(run);
    if (!home) return;
    for (const card of await rt.suggestions.cardsIn(home)) {
      if (card.kind === GATE_KIND && card.state === 'open' && asGatePayload(card.payload)?.runId === run.id) rt.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line });
      // A ticket step's card (workflows/step-actions.ts): nothing is changed on the tracker for a run that has stopped.
      if (card.kind === TICKET_KIND && card.state === 'open' && card.payload.run === run.id) rt.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line });
      // A decision card of the run's goes too (a report card stays: it says what happened).
      const factoryCard = card.kind === CARD_KIND && card.state === 'open' ? asCardPayload(card.payload) : null;
      if (factoryCard?.runId === run.id && factoryCard.mode === 'decision') rt.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line });
    }
  };
  const workingFolder = async (id: string, checkPlain = false): Promise<string | null> => {
    const state = await ws.state();
    const session = state.sessions.find((s) => s.id === id);
    if (!session) return null;
    const tree = workingTreeIn(state, session);
    if (tree.tree) return tree.tree.path;
    const project = state.projects.find((p) => p.id === session.startedIn);
    const source = project ? folderOf(project, session.folderId) : null;
    if (tree.reason !== MAIN_CHECKOUT || !project || !source || source.isGit || !existsSync(source.path)) return null;
    if (checkPlain) rt.checkPlainFolderFree(project, source, state.sessions, id);
    return source.path;
  };
  return {
    now: () => Date.now(),
    machine,
    leadOf: async (sessionId) => {
      const state = await ws.state();
      const session = state.sessions.find((s) => s.id === sessionId);
      if (!session) throw new Refused('A run is started from a session, and there is no such session.');
      const project = state.projects.find((p) => p.id === (session.landedIn ?? session.startedIn));
      if (!project) throw new Refused('A run works in a project, and this session has none. Move it into the project first.');
      // A turn the user starts in a child is private to that session.
      const link = childLinkOf(sessionId, state.links);
      const orchestrator = link && !isWorkflowLink(link) && !(rt.recordOf(sessionId)?.turnByUser ?? session.turnByUser) ? link.parentId : null;
      return { ...(orchestrator ? { orchestrator } : {}), project: project.id, repositories: project.away ? (project.elsewhere?.repos ?? []) : await ws.repos.ofProject(project) };
    },
    startStage: (leadId, stage, started) => rt.delegation.startStage(leadId, stage, started),
    chained: (parent, stage, child) => rt.foreman.fromWorkflow(parent, stage, child),
    startLead: (project, stage, started) => rt.delegation.startInputLead(project, stage, started),
    archiveRunSessions: async run => {
      // Stage IDs come from startStage/startLead. A caller, foreman or inherited lead is never
      // selected just for leading the run. Other delegated work stays open, even under a stage.
      const ids = new Set<string>();
      for (const [key, rec] of Object.entries(run.stages)) {
        const stage = run.def.stages[key];
        if (rec.session && rec.session !== run.input.session && stage && isSessionStage(stage)) ids.add(rec.session);
      }
      // A command-only arrival may have a workspace lead instead of a stage. Scheduled
      // workspaces have their own deletion path. Never take a session supplied by the caller.
      if (run.lead && run.input.kind !== 'session' && run.input.kind !== 'schedule' && !run.input.chain && !ids.has(run.lead)) {
        const detail = await ws.storedDetail(run.lead);
        if (detail?.workflowLead && !detail.agentSessionId && !detail.userSaid) ids.add(run.lead);
      }
      if (!ids.size) return;
      for (const other of await ws.runs.list()) {
        if (other.id === run.id || other.state === 'ended') continue;
        if (other.lead) ids.delete(other.lead);
        for (const rec of Object.values(other.stages)) if (rec.session) ids.delete(rec.session);
      }
      for (const id of ids) {
        const state = await ws.state();
        const session = state.sessions.find(s => s.id === id);
        if (!session || session.runsOn || session.purpose || session.state !== 'done' || session.turnByUser ||
            session.tags.length || session.request || state.pins.some(p => p.kind === 'session' && p.id === id) ||
            rt.isRunning(id) || rt.recordOf(id)?.queue.items.length || (await ws.storedDetail(id))?.queue?.items.length) continue;
        try {
          const failure = await rt.archiveSession(id, false, [id], true);
          if (failure) throw new Refused(failure.reason);
        } catch (error) {
          rt.notice(id, `Could not archive this workflow session. ${error instanceof Error ? error.message : String(error)}`, 'warning');
        }
      }
    },
    finishScheduledWorkspace: (lead, runs) => finishScheduledWorkspace(rt, ws, lead, runs),
    prepareLead: async (run) => {
      const state = await ws.state();
      const lead = state.sessions.find((s) => s.id === run.lead);
      if (lead && (run.input.kind === 'session' || (lead.purpose !== 'foreman' && lead.startedIn === run.project))) {
        await rt.recordOf(lead.id)?.launching;
        if (!(await workingFolder(lead.id, true))) {
          const session = (await ws.state()).sessions.find((s) => s.id === lead.id);
          throw new Refused(session?.state === 'attention' && session.note ? session.note : 'The lead has no working folder. Restore its worktree or start the run from a session with a project folder.');
        }
        return { lead: lead.id };
      }
      if (run.lead && !lead) throw new Refused('The run’s lead is gone. Start the run again in a project with a folder.');
      if (!run.project) throw new Refused('Choose a project with a folder before starting this workflow.');
      // Held from before its worktree exists, so the clean-up never sees the new checkout unclaimed; the runner lets go
      // once the run is stored with this lead.
      const id = randomUUID();
      const release = await rt.holdForWorkflow(id);
      const session = await rt.start({
        id,
        agent: rt.availableAgents()[0] ?? 'claude',
        projectId: run.project,
        prompt: `Prepare the workspace for the workflow “${run.def.name}”.`,
        title: run.def.name.slice(0, 60),
        permission: 'auto',
        prepareOnly: run.input.kind === 'schedule' ? 'scheduled' : true,
      }).catch((error: unknown) => {
        release();
        throw error;
      });
      return { lead: session.id, release };
    },
    projectFor: async (repository) => {
      const state = await ws.state();
      for (const project of state.projects) {
        if (project.away) continue;
        if ((await ws.repos.ofProject(project)).includes(repository)) return project.id;
      }
      return (await rt.nodeProjects?.cloneNamed(repository))?.id ?? null;
    },
    deliverRunNote: (session, note) => rt.note(session, noteText(note.fromTitle, note.fromId, note.text), {
      sessionId: note.fromId, title: note.fromTitle, body: note.text, kind: 'note',
    }),
    sendTurn: async (sessionId, text) => void (await rt.reply(sessionId, text, {}, { fromAgent: true })),
    stopTurn: (sessionId) => rt.stop(sessionId),
    working: (sessionId) => rt.isRunning(sessionId),
    folderOf: (leadId) => workingFolder(leadId),
    holdWorktree: (leadId) => rt.holdForWorkflow(leadId),
    commandScratch: commandScratch(dataDir),
    commandContext: async (run) => {
      const project = (await ws.state()).projects.find((p) => p.id === run.project)?.name ?? '';
      const arrival = run.input.arrival && run.input.sourceName === undefined ? await ws.arrivals.get(run.input.arrival) : null;
      return { project, source: arrival ? { name: arrival.source.name, at: arrival.at } : null };
    },
    commandSecrets: async (run, named) => {
      // Resolved as an MCP binding is: this computer's granted copy, for the run's own project (Vault design).
      const vault = rt.vault;
      if (!vault) throw new Refused('Kestrel Vault is unavailable on this computer, so the stage\'s secrets cannot be read.');
      const credentials = await vault.credentials(run.project ?? null);
      const project = (await ws.state()).projects.find((p) => p.id === run.project)?.name ?? 'of this run';
      const computer = rt.computerName || 'this computer';
      return resolveSecrets(named, credentials, computer, project);
    },
    pinArtifacts: (run) => rt.workflowArtifacts.pin(run),
    commandArtifacts: (run, names, folder) => rt.workflowArtifacts.supply(run, names, folder),
    runCommand: async (cwd, command, timeoutMs, vars, signal, secrets) => {
      const bin = rt.factoryStoreBin;
      const platform = hostPlatform();
      const pathVariable = COMMAND_INPUT_ENV.executableDir;
      const commandVars = bin ? {
        ...vars,
        [pathVariable]: resolve(bin),
        [COMMAND_INPUT_ENV.executable]: resolve(bin, platform === 'windows' ? 'kestrel.cmd' : 'kestrel'),
        KESTREL_DATA_DIR: dataDir,
        [COMMAND_INPUT_ENV.storeHost]: rt.factoryStoreHost,
      } : vars;
      const outcome = await runScript({ kind: 'setup', script: bin ? stageScript(command, process.env.SHELL, pathVariable, platform) : command, cwd, vars: commandVars, timeoutMs, signal, ...(secrets && Object.keys(secrets).length ? { secrets } : {}) });
      if (outcome.status === 'ok') return { code: 0, output: outcome.tail };
      if (outcome.status === 'failed') return { code: outcome.code ?? 1, output: outcome.tail };
      if (outcome.status === 'timed-out') return { code: 124, output: `It passed its time limit. ${outcome.tail}` };
      if (outcome.status === 'not-run') return { code: 127, output: outcome.reason };
      return { code: 130, output: `It was stopped. ${outcome.tail}` };
    },
    raiseGate: async (run, stageId) => {
      // The run page can still show a gate when its lead is unavailable.
      if (!run.lead) return;
      const home = await homeOf(run);
      if (!home) throw new Refused('The session it started from is gone.');
      await closeOpen(run, 'Asked again');
      // A card gate is drawn as its Factory Card, from the snapshot the step took (docs/designs/factory-cards.md).
      const card = run.def.stages[stageId]?.card ? decisionPayloadOf(run, stageId, Date.now()) : null;
      if (run.def.stages[stageId]?.card && !card) throw new Refused('The card gate has no snapshot to show.');
      await rt.suggestions.raise(home, run.lead, card ? { kind: CARD_KIND, ...card } : { kind: GATE_KIND, ...gatePayloadOf(run, stageId) });
    },
    raiseOptions: async (run) => {
      // A run with no session to hang its card on (an input's, before its first stage) is asked on its page.
      const home = await homeOf(run);
      if (!home || !run.lead) return;
      await closeOpen(run, 'Asked again');
      await rt.suggestions.raise(home, run.lead, { kind: GATE_KIND, ...optionsPayloadOf(run) });
    },
    closeGates: (run, line) => closeOpen(run, line),
    closeStaleStepCards: async (run) => {
      const home = await homeOf(run);
      if (!home) return;
      for (const card of await rt.suggestions.cardsIn(home)) {
        if (card.kind !== TICKET_KIND || card.state !== 'open' || card.payload.run !== run.id) continue;
        if (ticketCardStand(run, String(card.payload.stage ?? ''), String(card.payload.attempt ?? '')) === 'gone') rt.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: STEP_CARD_GONE });
      }
    },
    raiseReportCard: async (run, stageId) => {
      const card = reportPayloadOf(run, stageId);
      const home = await homeOf(run);
      if (!card || !home || !run.lead) return;
      await rt.suggestions.raise(home, run.lead, { kind: CARD_KIND, ...card });
    },
    hasAskCard: async (run) => {
      // With no session to hang it on, the run's page asks: nothing is missing.
      const home = await homeOf(run);
      if (!home || !run.lead) return true;
      // Only the card of what it waits on now counts: one left open from an earlier step is closed when this one is raised.
      return (await rt.suggestions.cardsIn(home)).some((card) => card.state === 'open' && (card.kind === GATE_KIND ? cardAsksNow(asGatePayload(card.payload), run) : card.kind === CARD_KIND && factoryCardAsksNow(asCardPayload(card.payload), run)));
    },
    tellLead: async (run, text) => {
      // Arrivals have their own notifications. A chained run reports through its parent workflow stage.
      if (run.input.kind !== 'session' || run.input.chain) return;
      const starter = run.input.session ?? run.lead;
      if (!starter) return;
      await Promise.all([
        rt.deliverWorkflowResult(starter, text),
        run.input.orchestrator && rt.delegation.reportWorkflow(starter, run.input.orchestrator, text),
      ]);
    },
    takeClaims: (sessionId) => rt.verifies.take(sessionId),
    askOf: async (sessionId) => {
      const session = (await ws.state()).sessions.find((s) => s.id === sessionId);
      const rec = session ? await rt.recordFor(session) : null;
      if (!session || !rec) return null;
      return stageAsk({ state: session.state, note: session.note, ownCard: openOwnCard(rec)?.title ?? null, messages: rec.messages });
    },
    showDesign: async (sessionId) => {
      const session = (await ws.state()).sessions.find((s) => s.id === sessionId);
      if (!session) return null;
      const reported = rt.workflowRunner.holdsReport(sessionId);
      const shown = await rt.designs.stageTurnEnded(session, rt.recordOf(sessionId)?.turnByUser === true, reported);
      // With "Check a design before it is built on" off, a design shown does not hold a stage that reported.
      if (!shown || (reported && !checksDesigns(await rt.whoDoesWhat.current()))) return null;
      return shown;
    },
    showClaims: async (sessionId, claims, authorId, went) => {
      const session = (await ws.state()).sessions.find((s) => s.id === sessionId);
      const handed = { claims: claims.claims.map((c) => ({ claim: c.claim, result: c.result as VerifyResult, note: c.note, shots: c.shots ?? [] })), summary: claims.summary };
      return session ? rt.verifies.showStage(session, handed, authorId, went) : null;
    },
    isVerify: async (does) => {
      const book = await rt.agentBook.view();
      const role = 'role' in does ? does.role : 'agent' in does ? book.agents.find((a) => a.id === does.agent)?.def.role : null;
      return kindOf(role ?? null, book.roles) === 'verify';
    },
  };
}
