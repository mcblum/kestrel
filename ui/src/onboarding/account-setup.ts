import type { SetupPermissions } from '@kestrel/agent-contract/shared/connect';

export const ACCOUNT_SETUP_CHOICES = [
  {
    key: 'syncSettings',
    topic: 'Configuration sync',
    title: 'Sync settings with this account?',
    explanation: 'If you turn on sync, Kestrel shares settings such as your model presets and the roles you assigned them, and each computer takes the ones it does not have yet. A setting a computer already has is not replaced. Kestrel does not automatically send API keys, passwords or other secrets.',
    options: ['Keep settings on this Mac', 'Sync settings across computers'],
  },
  {
    key: 'allowJobs',
    topic: 'Remote jobs',
    title: 'Let this account run jobs here?',
    explanation: 'This Mac will appear as available to the account. Jobs assigned here will run locally and send their progress and results back.',
    options: ['This machine is view-only', 'Allow jobs to run on this machine'],
  },
  {
    key: 'adoptProjects',
    topic: 'Project setup',
    title: 'Look for this account’s projects here?',
    explanation: 'Kestrel will look on this Mac for projects in the account, add the ones it finds here and report which projects are available here.',
    options: ['Skip project setup', 'Allow project setup'],
  },
] as const;

export type SetupDraft = Partial<SetupPermissions>;

export function completedChoices(draft: SetupDraft): SetupPermissions | null {
  const { syncSettings, allowJobs, adoptProjects } = draft;
  if (syncSettings === undefined || allowJobs === undefined || adoptProjects === undefined) return null;
  return { syncSettings, allowJobs, adoptProjects };
}

export function setupNext(step: number, nickname: string, draft: SetupDraft, joined: boolean) {
  if (step === 0) return nickname.trim() ? { page: 1 } : null;
  const decision = ACCOUNT_SETUP_CHOICES[step - 1];
  if (decision) return draft[decision.key] === undefined ? null : { page: step + 1 };
  if (step !== 4 || !joined) return null;
  const permissions = completedChoices(draft);
  return permissions ? { permissions } : null;
}
