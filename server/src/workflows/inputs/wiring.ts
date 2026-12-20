// The factories' input sources as the server builds them (start-server.ts): tickets through the ticket store and its
// sources, pull requests through the review requests the store holds, and the incoming hook through Kestrel Connect. With
// fake data none is watched: nothing outside is read, and the hook has no service.
import { pinnedProject } from '@kestrel/agent-contract/shared/factory-inputs';
import { join } from 'node:path';
import type { KestrelConnect } from '../../connect/link/connect.ts';
import type { ReviewRequestStore } from '../../review-requests/store.ts';
import type { SessionRuntime } from '../../runtime.ts';
import { PROTECTED_FILES } from '@kestrel/agent-contract/shared/protected-files';
import type { TicketSources } from '../../tickets/sources/index.ts';
import type { TicketStore } from '../../tickets/store.ts';
import type { Workspace } from '../../workspace.ts';
import { keptJobProjects } from '../../connect/link/jobs-sync.ts';
import { plainHookSecrets, sealedHookSecrets, type HookSecretStore } from './hook-secrets.ts';
import { hookInputSource, hookNotices, type HookCounts } from './hook.ts';
import { FactoryHooks } from './hooks-service.ts';
import { pullRequestInputSource } from './pull-requests.ts';
import type { InputSource } from './sources.ts';
import { ticketInputSource } from './tickets.ts';

export interface WorkflowInputWiring {
  sources: InputSource[];
  /** Making and changing a factory's addresses; null with fake data. */
  hooks: FactoryHooks | null;
  hookCounts(factory: string, input: string): HookCounts;
}

export interface WorkflowInputWiringDeps {
  workspace: Workspace;
  runtime: SessionRuntime;
  connect: Pick<KestrelConnect, 'hookLink' | 'hookAddress' | 'hooksPerAccount' | 'onJobNotice' | 'currentKeptOff' | 'jobExpectations'>;
  tickets: TicketStore;
  ticketSources: Pick<TicketSources, 'list'>;
  reviewRequests: ReviewRequestStore;
  dataDir: string;
  vaultKey: Buffer | null;
  fake: boolean;
}

const NONE: HookCounts = { dropped: {} };

export function hookSecretStore(dataDir: string, vaultKey: Buffer | null): HookSecretStore {
  return vaultKey ? sealedHookSecrets(join(dataDir, PROTECTED_FILES.hooksSealed), vaultKey) : plainHookSecrets(join(dataDir, PROTECTED_FILES.hooksPlain));
}

export function workflowInputSources(deps: WorkflowInputWiringDeps): WorkflowInputWiring {
  if (deps.fake) return { sources: [], hooks: null, hookCounts: () => NONE };
  const { workspace, runtime, connect } = deps;
  const secrets = hookSecretStore(deps.dataDir, deps.vaultKey);
  const link = connect.hookLink();
  const expectations = connect.jobExpectations(Date.now);
  /** The name of the project of a repository kept off Kestrel Connect, or null. */
  const keptOff = async (repository: string): Promise<string | null> => {
    const off = await connect.currentKeptOff();
    if (!(await keptJobProjects(workspace, off)).includes(repository)) return null;
    const state = await workspace.state();
    for (const p of [...state.projects, ...state.archived.projects]) if (off.includes(p.id) && (await workspace.repos.ofProject(p)).includes(repository)) return p.name;
    return repository;
  };
  // By id or by name, as the factory's own check of a pin reads it (`factoryInputProblem`): a pin may still name its workflow.
  const workflowProject = (id: string): Promise<string | null> => runtime.workflows.named(id).then((w) => w.def.project, () => null);
  // The hooks' feed only: a `changed` notice that names only the expectations does not wake it.
  const notices = hookNotices((listener) => connect.onJobNotice(listener, 'hooks'));
  const hook = hookInputSource({
    link,
    connected: () => expectations.link() !== null,
    secrets,
    keptOff: async (ref) => {
      const project = ref.input.pin ? pinnedProject(ref.input.pin, await workflowProject(ref.input.pin.workflow)) : null;
      return project !== null && (await keptOff(project)) !== null;
    },
    onNotice: notices.onNotice,
  });
  return {
    sources: [
      ticketInputSource({ store: deps.tickets, sources: () => deps.ticketSources.list(), run: (id) => runtime.workflows.run(id).catch(() => null), now: Date.now }),
      pullRequestInputSource(deps.reviewRequests),
      hook,
    ],
    hooks: new FactoryHooks({ factories: runtime.factories, link, secrets, address: (id, secret) => connect.hookAddress(id, secret), limit: () => connect.hooksPerAccount().catch(() => null), keptOff, workflowProject, secretsChanged: notices.secretsChanged,
      me: () => runtime.elsewhere?.here()?.id ?? null,
      signingThere: (machine, factoryId, inputId, signing) => runtime.held.perform('hook.signing', { factoryId, inputId, signing }, { at: machine }),
      backfillMark: { get: () => workspace.readSetting('hooks-held-on'), put: (value) => workspace.writeSetting('hooks-held-on', value) } }),
    hookCounts: (factory, input) => hook.counts(factory, input),
  };
}
