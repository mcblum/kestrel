import { childLinkOf, isWorkflowLink } from '@kestrel/agent-contract/core';
import { leadBaseOf } from '@kestrel/agent-contract/workflows';
import { noteText } from '@kestrel/agent-contract/sessions';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hostPlatform, stageScript } from '@kestrel/agent-host/host';
import { COMMAND_INPUT_ENV } from '@kestrel/agent-contract/workflows';
import { resolveSecrets } from '@kestrel/agent-contract/workflows';
// What the workflow runner asks of the rest of Kestrel (workflows/runner.ts `WorkflowHost`), carried out by the functions
// the rest already uses: a stage's session is the delegation's `startStage`, a turn is the runtime's `reply`, a command is
// a project script's run, a gate is a card raised on the top of the lead's tree as a design or verify card is.
import { existsSync } from 'node:fs';
import { MAIN_CHECKOUT } from '@kestrel/code-review';
import { workingTreeIn } from '../working-tree.ts';
import { folderOf } from '@kestrel/agent-contract/projects';
import { commandScratch } from './command-files.ts';
import { runScript } from '../project-scripts/run.ts';
import { Refused } from '@kestrel/agent-contract/core';
import type { SessionRuntime } from '../runtime.ts';
import { requestCardHome } from '@kestrel/code-review';
import { TICKET_KIND } from '../suggestions/ticket-kind.ts';
import { attemptOf, ticketCardStand } from './step-actions.ts';
import { STEP_CARD_GONE } from '@kestrel/agent-contract/workflows';
import { kindOf } from '@kestrel/agent-contract/core';
import { leadElsewhere, startsLikeInput, type Run } from '@kestrel/agent-contract/workflows';
import { RUN_LEAD_TEXT_MAX, type RunLeadCardKind } from '@kestrel/agent-contract/workflows';
import { closeRunCards } from './run-lead.ts';
import { isSessionStage } from '@kestrel/agent-contract/workflows';
import type { Workspace } from '../workspace.ts';
import { asGatePayload, GATE_KIND, cardAsksNow } from '@kestrel/factories';
import { gatePayloadOf, optionsPayloadOf } from '@kestrel/factories';
import { openOwnCard } from '../runtime/events.ts';
import { asCardPayload, CARD_KIND, decisionPayloadOf, factoryCardAsksNow, reportPayloadOf } from '@kestrel/agent-contract/factories';
import { stageAsk } from '../shared/stage-asks.ts';
import { checksDesigns } from '@kestrel/agent-contract';
import { type VerifyResult } from '@kestrel/agent-contract/reviews';
import { finishScheduledWorkspace, saveFindings } from './scheduled-workspace.ts';
import type { WorkflowHost } from './runner.ts';
import { readUsage } from '@kestrel/agent-contract/core';
import { leadTitleOf } from './run-title.ts';

export function kestrelWorkflowHost(rt: SessionRuntime, ws: Workspace, machine: () => string, dataDir: string): WorkflowHost {
  /** Where a run's gate cards are shown: the top of the lead's tree, by the rule the design and verify cards use. */
  const homeOf = async (run: Run): Promise<string | null> => {
    if (!run.lead) return null;
    const state = await ws.state();
    return requestCardHome(run.lead, state.links, state.workstreams, (id) => state.sessions.some((s) => s.id === id));
  };
  /** A run's open gate and options cards, taken down with a line: here, or by its lead's computer when led from there. */
  const closeOpen = async (run: Run, line: string): Promise<void> => {
    const away = leadAway(run);
    if (away) return rt.runLeads.send(away.machine, { session: away.session, run: run.id, event: 'close', line });
    const home = await homeOf(run);
    if (home) await closeRunCards(rt.suggestions, home, run.id, line);
  };
  /** The lead on another computer of a run led from there, which is given what a local lead is (workflows/run-lead.ts). */
  const leadAway = (run: Run): { session: string; machine: string } | null => {
    const away = leadElsewhere(run);
    return away && away.machine !== machine() ? away : null;
  };
  /** A card for the lead: raised in its conversation here, or sent to its computer. */
  const raiseFor = async (run: Run, kind: RunLeadCardKind, payload: object, again: boolean): Promise<boolean> => {
    const away = leadAway(run);
    if (!away) return false;
    await rt.runLeads.send(away.machine, { session: away.session, run: run.id, event: 'raise', kind, payload: { ...payload } as Record<string, unknown>, ...(again ? { again } : {}) });
    return true;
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
    // A run's few-word title, from the providers that title sessions (runtime/titling.ts).
    titleRun: (text) => rt.titler.titleOfText(text),
    // Only while the session still has the name it was given: a rename by the user wins.
    retitleSession: (sessionId, from, to) => ws.retitleSession(sessionId, from, to),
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
      if (run.lead && startsLikeInput(run) && run.input.kind !== 'schedule' && !run.input.chain && !ids.has(run.lead)) {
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
    saveFindings: (run) => saveFindings(rt, run),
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
      // A lead is never replaced: a fresh checkout would leave behind what its branch holds. One only archived is restored
      // first; a scheduled run that ended as failed keeps its workspace for a while (runner.ts `RETRY_WORKSPACE_KEEP_MS`).
      const archived = run.lead && !lead ? state.archived.sessions.some((s) => s.id === run.lead) : false;
      if (archived) throw new Refused('The run’s lead is archived. Restore it, then retry the stage.');
      if (run.lead && !lead) throw new Refused('The run’s workspace is gone (a scheduled run that failed keeps it for 7 days). Start the run again.');
      if (!run.project) throw new Refused('Choose a project with a folder before starting this workflow.');
      // A run whose open stage names a base (release-lines-plan.md, B.5) cuts its lead from that base, resolved here on
      // the computer that holds the project, so its request is not opened from a branch cut from the default branch.
      // Refused, with the reason, before anything is made.
      const base = leadBaseOf(run.def);
      const cutFrom = base ? await rt.releaseLines.requestBaseAt(run.project, base, run.options) : undefined;
      // Held from before its worktree exists, so the clean-up never sees the new checkout unclaimed; the runner lets go
      // once the run is stored with this lead.
      const id = randomUUID();
      const title = leadTitleOf(run);
      const release = await rt.holdForWorkflow(id);
      const session = await rt.start({
        id,
        agent: rt.availableAgents()[0] ?? 'claude',
        projectId: run.project,
        prompt: `Prepare the workspace for the workflow “${run.def.name}”.`,
        title,
        permission: 'auto',
        // The exact commit of the host's branch (round 3, finding 16), with that branch as the lead's base.
        ...(cutFrom ? { start: { head: cutFrom.sha, base: cutFrom.sha, baseRef: cutFrom.branch } } : {}),
        prepareOnly: run.input.kind === 'schedule' ? 'scheduled' : true,
      }).catch((error: unknown) => {
        release();
        throw error;
      });
      // The concrete branch the lead was cut from: its request opens against exactly it, never a base resolved again later.
      if (cutFrom) await ws.setDetail(session.id, { requestBase: { run: run.id, branch: cutFrom.branch } });
      // What a request the foreman routed causes stays one piece of work, nested with the foreman: each run's own lead
      // joins the foreman's workstream, as its stage sessions did when the foreman led the run.
      if (lead?.purpose === 'foreman') await ws.joinRequestWorkstream(lead.id, [session.id], run.def.name).catch(() => false);
      return { lead: session.id, release, created: { title } };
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
    // What a stage's session runs on and has spent: the live record's, else what was stored for it (shared/stage-ran.ts).
    stageRan: async (sessionId) => {
      const session = (await ws.state()).sessions.find((s) => s.id === sessionId);
      if (!session) return null;
      const live = rt.recordOf(sessionId);
      const stored = live ? null : await ws.storedDetail(sessionId);
      const settings = live?.settings ?? stored?.settings;
      const effort = settings?.effort?.trim();
      return { ran: { agent: session.agent, model: settings?.model ?? '', ...(effort ? { effort } : {}) }, usage: live ? live.usage : readUsage(stored?.usage) };
    },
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
      if (outcome.status === 'failed') return { code: outcome.code ?? 1, synthetic: outcome.code === null, output: outcome.tail };
      if (outcome.status === 'timed-out') return { code: 124, synthetic: true, output: `It passed its time limit. ${outcome.tail}` };
      if (outcome.status === 'not-run') return { code: 127, synthetic: true, output: outcome.reason };
      return { code: 130, synthetic: true, output: `It was stopped. ${outcome.tail}` };
    },
    raiseGate: async (run, stageId) => {
      // A card gate is drawn as its Factory Card, from the snapshot the step took (docs/designs/factory-cards.md).
      const card = run.def.stages[stageId]?.card ? decisionPayloadOf(run, stageId, Date.now()) : null;
      if (run.def.stages[stageId]?.card && !card) throw new Refused('The card gate has no snapshot to show.');
      if (await raiseFor(run, card ? CARD_KIND : GATE_KIND, card ?? gatePayloadOf(run, stageId), true)) return;
      // The run page can still show a gate when its lead is unavailable.
      if (!run.lead) return;
      const home = await homeOf(run);
      if (!home) throw new Refused('The session it started from is gone.');
      await closeOpen(run, 'Asked again');
      await rt.suggestions.raise(home, run.lead, card ? { kind: CARD_KIND, ...card } : { kind: GATE_KIND, ...gatePayloadOf(run, stageId) });
    },
    raiseOptions: async (run) => {
      if (await raiseFor(run, GATE_KIND, optionsPayloadOf(run), true)) return;
      // A run with no session to hang its card on (an input's, before its first stage) is asked on its page.
      const home = await homeOf(run);
      if (!home || !run.lead) return;
      await closeOpen(run, 'Asked again');
      await rt.suggestions.raise(home, run.lead, { kind: GATE_KIND, ...optionsPayloadOf(run) });
    },
    closeGates: (run, line) => closeOpen(run, line),
    closeStaleStepCards: async (run) => {
      // Led from another computer: its ticket cards there of any try but the one the run is at now go.
      const away = leadAway(run);
      if (away) {
        const live = run.at && ticketCardStand(run, run.at, attemptOf(run, run.at)) !== 'gone' ? attemptOf(run, run.at) : '';
        return rt.runLeads.send(away.machine, { session: away.session, run: run.id, event: 'stale', line: STEP_CARD_GONE, live });
      }
      const home = await homeOf(run);
      if (!home) return;
      for (const card of await rt.suggestions.cardsIn(home)) {
        if (card.kind !== TICKET_KIND || card.state !== 'open' || card.payload.run !== run.id) continue;
        if (ticketCardStand(run, String(card.payload.stage ?? ''), String(card.payload.attempt ?? '')) === 'gone') rt.suggestions.replace({ ...card, state: 'expired', answeredAt: Date.now(), line: STEP_CARD_GONE });
      }
    },
    raiseReportCard: async (run, stageId) => {
      const card = reportPayloadOf(run, stageId);
      if (card && await raiseFor(run, CARD_KIND, card, false)) return;
      const home = await homeOf(run);
      if (!card || !home || !run.lead) return;
      await rt.suggestions.raise(home, run.lead, { kind: CARD_KIND, ...card });
    },
    hasAskCard: async (run) => {
      // With no session to hang it on, the run's page asks: nothing is missing. A lead elsewhere is sent its card, held
      // until that computer answered (workflows/run-lead.ts): nothing is missing either.
      if (leadAway(run)) return true;
      const home = await homeOf(run);
      if (!home || !run.lead) return true;
      // Only the card of what it waits on now counts: one left open from an earlier step is closed when this one is raised.
      return (await rt.suggestions.cardsIn(home)).some((card) => card.state === 'open' && (card.kind === GATE_KIND ? cardAsksNow(asGatePayload(card.payload), run) : card.kind === CARD_KIND && factoryCardAsksNow(asCardPayload(card.payload), run)));
    },
    tellLead: async (run, text) => {
      // Arrivals have their own notifications. A chained run reports through its parent workflow stage.
      if (run.input.kind !== 'session' || run.input.chain) return;
      const away = leadAway(run);
      if (away) return rt.runLeads.send(away.machine, { session: away.session, run: run.id, event: 'tell', text: text.slice(0, RUN_LEAD_TEXT_MAX), ...(run.input.orchestrator ? { orchestrator: run.input.orchestrator } : {}) });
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
