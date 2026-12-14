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
export interface CliUpdatesView {
  rows: CliRow[];
  history: CliReceipt[];
  startup: boolean;
  relaunchBlocked?: string;
  computer: string;
  checkedAt: number;
}
