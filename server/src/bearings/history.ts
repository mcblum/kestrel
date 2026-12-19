import { SideAskFailed } from '@kestrel/agent-host/agents/side-ask';
import { material, needsClassification, objectiveOf, type SessionMoments } from '../shared/bearings.ts';
import { projectOfSession } from '@kestrel/agent-contract/shared/project-groups';
import { activityAt } from '@kestrel/agent-contract/shared/session-order';
import { bearingId, classifications, CLASSIFY_HISTORY, objectiveCatalog, type Classification } from './objectives.ts';
import { isWorking, readableSessions } from './owed.ts';
import type { ObjectiveHints, PassDeps, PassReport } from './pass.ts';
import { READ_TIMEOUT_MS } from './reader.ts';

/** Enrich stored evidence in place so existing citations, read marks and source rows survive an upgrade. */
export async function classifyHistory(deps: PassDeps, report: PassReport, sessionIds: readonly string[], hints: ObjectiveHints, hidden?: ReadonlySet<string>): Promise<void> {
  const pending = [];
  for (const sessionId of sessionIds) {
    const record = await deps.db.getMoments(sessionId);
    for (const moment of record?.moments ?? []) {
      if (deps.period && (moment.at < deps.period.start || moment.at >= deps.period.end)) continue;
      if (needsClassification(moment) && !hidden?.has(bearingId(moment))) pending.push({ sessionId, moment });
    }
  }
  const { limits, includeImported } = deps.settings;
  let cursor = 0;
  while (cursor < pending.length && !deps.stopped()) {
    const state = await deps.state();
    const sessions = [...state.sessions, ...state.archived.sessions];
    const readable = readableSessions({
      sessions, links: state.links, includeImported, keptOff: deps.keptOff(),
    });
    const allowed = new Set(readable.map((session) => session.id));
    const eligible = new Map(sessions.filter((session) => allowed.has(session.id)).map((session) => [session.id, session]));
    const projects = new Map([...state.projects, ...state.archived.projects].map((project) => [project.id, project.name]));
    const workstreams = new Map([...state.workstreams, ...state.archivedWorkstreams].flatMap(workstream =>
      workstream.sessionIds.map(id => [id, workstream.name] as const)));
    const names = [...hints].flatMap(([sessionId, names]) => eligible.has(sessionId) ? names : []);
    const batch: typeof pending = [];
    const input = [];
    const catalog = objectiveCatalog(names, Math.floor(limits.charsAnAsk / 4));
    let remaining = limits.charsAnAsk - catalog.length - 40;
    while (cursor < pending.length && batch.length < limits.momentsAnAsk) {
      const entry = pending[cursor]!;
      cursor += 1;
      const session = eligible.get(entry.sessionId);
      if (!session || isWorking(session) || deps.now() - activityAt(session) < limits.quietMinutes * 60_000) continue;
      const { kind, text, quote } = entry.moment;
      const project = projects.get(projectOfSession(session) ?? '');
      const row = JSON.stringify({
        index: batch.length, kind, text, quote,
        session: session.title.slice(0, 240), project: project?.slice(0, 240), workstream: workstreams.get(session.id)?.slice(0, 240),
      });
      if (row.length + 1 > remaining && batch.length > 0) {
        cursor -= 1;
        break;
      }
      remaining -= row.length + 1;
      input.push(row);
      batch.push(entry);
    }
    if (!batch.length) break;
    const held = await deps.gate();
    if (held) {
      report.held = held;
      report.historyHeld = !deps.stopped();
      return;
    }

    let result = new Map<number, Classification>();
    let tokens;
    try {
      const answer = await deps.ask.ask({
        instruction: CLASSIFY_HISTORY,
        input: catalog + `<conversation>\n[${material(input.join(','))}]\n</conversation>`,
        model: deps.model, effort: deps.effort, timeoutMs: deps.timeoutMs ?? READ_TIMEOUT_MS,
      });
      tokens = answer.tokens;
      result = classifications(answer.text, batch.length);
    } catch (error) {
      if (error instanceof SideAskFailed && error.refused) return;
      tokens = error instanceof SideAskFailed ? error.tokens : null;
    }
    report.asks += 1;
    await deps.spent({ kind: 'read', agent: deps.ask.agent, model: deps.model, tokens, failed: result.size !== batch.length, moments: 0 });

    const bySession = new Map<string, Map<string, Classification | undefined>>();
    for (const [index, { sessionId, moment }] of batch.entries()) {
      const updates = bySession.get(sessionId) ?? new Map<string, Classification | undefined>();
      updates.set(moment.id, result.get(index));
      bySession.set(sessionId, updates);
    }
    const saved = new Map<string, SessionMoments>();
    // Read before the transaction: the book keeps its own (field-book.ts).
    const hidden = new Set(await deps.hidden());
    await deps.db.transaction(async (tx) => {
      for (const [sessionId, updates] of bySession) {
        const current = await tx.getMoments(sessionId);
        if (!current) continue;
        const moments = current.moments.map((moment) => {
          const classification = updates.get(moment.id);
          if (!updates.has(moment.id) || !needsClassification(moment)) return moment;
          if (!classification) {
            const session = eligible.get(sessionId)!;
            const objective = moment.objective ?? objectiveOf(workstreams.get(sessionId)) ?? objectiveOf(projects.get(projectOfSession(session) ?? ''));
            const next = { ...moment, objective, activityGroupingAttempts: (moment.activityGroupingAttempts ?? 0) + 1 };
            if (hidden.has(bearingId(moment)) || hidden.has(bearingId(next))) next.objective = moment.objective;
            return next;
          }
          const { activityGroupingAttempts: _attempts, ...evidence } = moment;
          const next: typeof moment = {
            ...evidence, brief: classification.brief ?? evidence.brief, activityGrouped: true, objective: classification.objective,
            completed: moment.kind === 'deferred' ? false : moment.completed ?? classification.completed,
          };
          const from = bearingId(moment);
          const to = bearingId(next);
          // Keep both sides of an existing visibility boundary under their original IDs.
          if (hidden.has(from) || hidden.has(to)) next.objective = moment.objective;
          return next;
        });
        if (!(await tx.putMoments(sessionId, { ...current, moments }))) continue;
        saved.set(sessionId, { ...current, moments });
      }
    });
    for (const [sessionId, record] of saved) deps.stored(sessionId, record);
  }
}
