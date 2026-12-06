import { randomUUID } from 'node:crypto';
import { changeChecklist, readChecklist } from './edit.ts';
// Bearings reads the compact followup projection persisted with each transcript.
import type { Persistence } from '../persistence/types.ts';
import type { WorkspaceState } from '../model.ts';
import { archivedIn, followupsView, type FollowupRow, type FollowupsView } from '../shared/followups.ts';
import type { Followup } from '../model.ts';
import type { FollowupRuns } from './runs.ts';
import type { SessionRuntime } from '../runtime.ts';
import type { Workspace } from '../workspace.ts';
import { Refused } from '../refused.ts';

const PINNED_KEY = 'followups.pinned';

const MANUAL_KEY = 'followups.manual';
async function manualRows(db: Pick<Persistence, 'getSetting'>): Promise<FollowupRow[]> {
  return JSON.parse(await db.getSetting(MANUAL_KEY) ?? '[]');
}

export interface FollowupSaved {
  sessionId: string;
  turn: string;
  replyId: string | null;
  followup: Followup;
}

export interface FollowupsDeps {
  settings: Pick<Persistence, 'getSetting' | 'putSetting' | 'deleteSetting' | 'listFollowups' | 'transaction'>;
  /** `view()` is the account's: an archived session on another computer frees its item as one here does. */
  workspace: { state(): Promise<WorkspaceState>; view(): Promise<WorkspaceState>; onChange(listener: () => void): () => void };
  runtime: { onFollowup(listener: (saved: FollowupSaved) => void): () => void };
}

export class FollowupsService {
  runs?: FollowupRuns;
  private chain: Promise<unknown> = Promise.resolve();
  private json: Promise<string> | null = null;
  private lastPushed: string | null = null;
  private pushQueued = false;
  private readonly listeners = new Set<(json: string) => void>();
  private readonly unsubscribe: (() => void)[];
  constructor(private readonly deps: FollowupsDeps) {
    this.unsubscribe = [
      deps.runtime.onFollowup(() => this.changed()),
      // A session renamed, filed, archived or deleted changes what a row says.
      deps.workspace.onChange(() => this.changed()),
    ];
  }

  /** One write at a time, so two saves never lose each other. */
  private write<T>(run: () => Promise<T>): Promise<T> {
    const done = this.chain.then(run);
    this.chain = done.catch(() => undefined);
    return done;
  }

  async view(): Promise<FollowupsView> {
    return JSON.parse(await this.viewJson()) as FollowupsView;
  }

  viewJson(): Promise<string> {
    this.json ??= (async () => {
      const [entries, state, pinned, manual] = await Promise.all([this.deps.settings.listFollowups(), this.deps.workspace.state(), this.deps.settings.getSetting(PINNED_KEY), manualRows(this.deps.settings)]);
      return JSON.stringify(followupsView(entries, state.sessions, state.archived.sessions, pinned, manual));
    })();
    const built = this.json;
    built.catch(() => { if (this.json === built) this.json = null; });
    return built;
  }

  saveManual(id: string | null, body: Record<string, unknown>, internal = false): Promise<FollowupsView> {
    return this.write(async () => {
      let projectId: string | null = null;
      const state = await this.deps.workspace.state();
      const isArchived = archivedIn(await this.deps.workspace.view());
      if (id === null && body.projectId != null) {
        const { projects } = state;
        const project = projects.find(p => p.id === body.projectId && !p.away);
        if (!project) throw new Refused('This project is no longer available.');
        projectId = project.id;
      }
      await this.deps.settings.transaction(async tx => {
        const rows = await manualRows(tx);
        if (id === null) {
          const checklist = readChecklist(body);
          const key = randomUUID();
          rows.push({ ...checklist, id: key, turn: key, at: Date.now(), sessionId: null, sessionTitle: '',
            projectId, archived: false, replyId: null });
          await tx.putSetting(PINNED_KEY, key);
        } else {
          const row = rows.find(entry => entry.id === id);
          if (!row) throw new Refused('That followup is no longer listed.');
          Object.assign(row, changeChecklist(row, body, internal, isArchived));
        }
        await tx.putSetting(MANUAL_KEY, JSON.stringify(rows));
      });
      this.changed();
      return this.view();
    });
  }

  async patch(row: FollowupRow, body: Record<string, unknown>, runtime: SessionRuntime, workspace: Workspace): Promise<FollowupRow> {
    if (!row.sessionId) {
      const view = await this.saveManual(row.id, body, true);
      return view.rows.find(entry => entry.id === row.id)!;
    }
    const state = await workspace.state();
    const session = [...state.sessions, ...state.archived.sessions].find(entry => entry.id === row.sessionId);
    if (!session) throw new Refused('The source session is unavailable.');
    const isArchived = archivedIn(await workspace.view());
    await runtime.recordFor(session);
    const changed = await runtime.updateFollowup(session, row.turn, current => {
      if (!current) throw new Refused('The source followup is unavailable.');
      return changeChecklist(current, body, true, isArchived);
    });
    return { ...row, ...changed };
  }

  /** Pin one followup (the one shown beside every page), or none. */
  setPinned(id: string | null): Promise<FollowupsView> {
    return this.write(async () => {
      if (id !== null && !(await this.view()).rows.some((row) => row.id === id && !row.followupArchived)) throw new Refused('That followup is no longer listed.');
      if (id === null) await this.deps.settings.deleteSetting(PINNED_KEY);
      else await this.deps.settings.putSetting(PINNED_KEY, id);
      this.changed();
      return this.view();
    });
  }

  /** Told the view, whole, whenever it changes. */
  onChange(listener: (json: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    this.json = null;
    if (this.pushQueued) return;
    this.pushQueued = true;
    queueMicrotask(() => {
      this.pushQueued = false;
      if (!this.listeners.size) return;
      void this.viewJson().then((json) => {
        if (json === this.lastPushed) return;
        this.lastPushed = json;
        for (const listener of this.listeners) listener(json);
      }, () => undefined);
    });
  }

  close(): void {
    for (const stop of this.unsubscribe) stop();
    this.listeners.clear();
  }
}
