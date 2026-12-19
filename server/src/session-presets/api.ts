// HTTP routes for New session's session presets (shared/session-presets.ts). The UI's only; no Kestrel tool reaches them.
// They are kept in the account's settings book (settings/book.ts), so every computer of the account has the same ones.
//
//   GET    /api/session-presets          200 { presets: SessionPreset[] }  (Unscoped ones and those whose project this computer has)
//   PUT    /api/session-presets  { preset } 200 { presets } | 400 { error }
//   DELETE /api/session-presets/<id>     200 { presets }
import { folderName } from '@kestrel/agent-contract/shared/project-folders';
import { asSessionPreset, localPresets, SESSION_PRESETS_KEY, SESSION_PRESETS_MAX, storedPresets, toStored, type PresetProject, type SessionPreset } from '@kestrel/agent-contract/shared/session-presets';
import type { ProjectNames } from '../shared/account-settings.ts';
import type { Project } from '@kestrel/agent-contract/model';
import type { SettingStore } from '../suggestions/prefs.ts';

export type SessionPresetsAnswer = { status: number; body: unknown };
type ReadBody = () => Promise<Record<string, unknown>>;

export interface SessionPresetsDeps {
  settings: SettingStore;
  names: () => Promise<ProjectNames>;
  projects: () => Promise<readonly Project[]>;
}

const asPresetProjects = (projects: readonly Project[]): PresetProject[] => projects.map((p) => ({ id: p.id, folders: p.folders.map((f) => ({ id: f.id, name: folderName(f) })) }));

export class SessionPresets {
  constructor(private readonly deps: SessionPresetsDeps) {}

  /** Everything the book holds, kept whole: a preset of a project this computer lacks is never dropped from here. */
  private async stored() {
    const raw = await this.deps.settings.getSetting(SESSION_PRESETS_KEY);
    try {
      return storedPresets(raw === null ? {} : JSON.parse(raw));
    } catch {
      return {};
    }
  }

  async list(): Promise<SessionPreset[]> {
    const [stored, names, projects] = await Promise.all([this.stored(), this.deps.names(), this.deps.projects()]);
    return localPresets(stored, names.idsOf, asPresetProjects(projects));
  }

  async put(raw: unknown): Promise<SessionPreset[] | { error: string }> {
    const checked = asSessionPreset(raw);
    if ('reason' in checked) return { error: checked.reason };
    const [stored, names, projects] = await Promise.all([this.stored(), this.deps.names(), this.deps.projects()]);
    const { preset } = checked;
    if (preset.projectId !== null) {
      const project = projects.find((p) => p.id === preset.projectId && !p.away);
      if (!project) return { error: 'That project is not on this computer.' };
      if (preset.folderId && !project.folders.some((f) => f.id === preset.folderId)) return { error: 'That folder is not in the project.' };
    }
    if (!stored[preset.id] && Object.keys(stored).length >= SESSION_PRESETS_MAX) return { error: `There are at most ${SESSION_PRESETS_MAX} session presets. Delete one first.` };
    const value = toStored(preset, names.scopeOf, asPresetProjects(projects));
    if (!value) return { error: 'That project is not on this computer.' };
    await this.deps.settings.putSetting(SESSION_PRESETS_KEY, JSON.stringify({ ...stored, [preset.id]: value }));
    return this.list();
  }

  async remove(id: string): Promise<SessionPreset[]> {
    const stored = await this.stored();
    if (stored[id]) {
      const { [id]: _gone, ...rest } = stored;
      await this.deps.settings.putSetting(SESSION_PRESETS_KEY, JSON.stringify(rest));
    }
    return this.list();
  }
}

export async function sessionPresetsRoute(parts: readonly string[], method: string, readBody: ReadBody, presets: SessionPresets): Promise<SessionPresetsAnswer | null> {
  if (parts[1] !== 'session-presets') return null;
  if (parts.length === 2 && method === 'GET') return { status: 200, body: { presets: await presets.list() } };
  if (parts.length === 2 && method === 'PUT') {
    const body = await readBody();
    const answer = await presets.put(body.preset);
    return 'error' in answer ? { status: 400, body: answer } : { status: 200, body: { presets: answer } };
  }
  if (parts.length === 3 && method === 'DELETE') return { status: 200, body: { presets: await presets.remove(decodeURIComponent(parts[2]!)) } };
  return null;
}
