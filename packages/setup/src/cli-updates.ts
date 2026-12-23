export type UpdatableCli = 'codex' | 'opencode';
export type UpdatedProvider = UpdatableCli | 'claude';
export type CliPhase = 'queued' | 'installing' | 'relaunch' | 'checking' | 'check-failed' | 'models' | 'done' | 'failed';
export interface CliReceipt {
  agent: UpdatedProvider;
  appVersion?: string;
  from: string;
  to: string;
  phase: CliPhase;
  before: string[];
  models?: string[];
  removedModels?: string[];
  reason?: string;
  at: number;
}
export interface CliRow {
  agent: UpdatedProvider;
  installed: string;
  available?: string;
  reason?: string;
  busy?: string;
  receipt?: CliReceipt;
}
export interface CompatibilityResult {
  provider: UpdatedProvider;
  version: string;
  status: 'passed' | 'issue';
  testedAt: string;
  detail: string;
}

export interface CompatibilityFeed {
  schema: 1;
  release: string;
  platform: string;
  results: CompatibilityResult[];
}

export interface CliUpdatesView {
  compatibility?: CompatibilityFeed;
  compatibilityUnavailable?: boolean;
  rows: CliRow[];
  history: CliReceipt[];
  startup: boolean;
  modelChanges: CliModelChange[];
  relaunchBlocked?: string;
  computer: string;
  checkedAt: number;
}

export interface CliModelChange {
  agent: UpdatableCli;
  added: string[];
  removed: string[];
}
