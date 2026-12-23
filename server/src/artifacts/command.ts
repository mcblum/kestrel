// The server's side of `kestrel artifacts` (shared/artifact-command.ts), for the node's socket and the app's loopback
// listener alike. Inside a command stage the run is known by its token (workflows/runner.ts `commandOf`), never by what
// the environment says, so a run never changes what it may run and its saves are the run's; outside one the maker is
// `kestrel artifacts` on this computer, whose save to a held artifact waits for the user as any session's does.
import { Refused } from '@kestrel/agent-contract/core';
import {
  ARTIFACT_VERSION_MAX_BYTES,
  ARTIFACT_WORDS,
  ARTIFACT_WORDS_MAX,
  artifactDescription,
  artifactExpiryFrom,
  artifactKind,
  expiresAt,
  artifactName,
  artifactNameKey,
  artifactNameProblem,
  currentVersion,
  findVersion,
  isHeld,
  isRemoved,
  isRunnable,
  keptVersions,
  kindLabel,
  sameScope,
  scopeKey,
  versionNumber,
  ARTIFACT_DESCRIPTION_MAX,
  type ArtifactMaker,
  type ArtifactRecord,
  type ArtifactScope,
} from '@kestrel/agent-contract/artifacts';
import { asArtifactCommand, commandExpiry, COMMAND_ENDED, type ArtifactCommand, type ArtifactCommandAnswer } from '../shared/artifact-command.ts';
import type { Run } from '@kestrel/agent-contract/workflows';
import type { ArtifactStore } from './store.ts';

export interface ArtifactCommandDeps {
  store: ArtifactStore;
  /** The run and stage of the command a token was made for, while it runs. */
  commandOf(token: string): Promise<{ run: Run; stage: string } | null>;
  /** A project of this computer by its id or name, as an artifact scope (Vault's project id); null when there is none. */
  projectScope(given: { id?: string | null; name?: string }): Promise<{ id: string; name: string } | null>;
  /** The account's factories (not The Nest): to name one as a scope. */
  factories(): Promise<readonly { id: string; name: string }[]>;
  factoriesOn(): boolean;
  scopeName(scope: ArtifactScope): Promise<string>;
  namedNow(scope: ArtifactScope, name: string): Promise<boolean>;
  computer(): string;
}

const LIST_MAX = 500;

export class ArtifactCommands {
  constructor(private readonly deps: ArtifactCommandDeps) {}

  async handle(raw: unknown): Promise<ArtifactCommandAnswer> {
    const request = asArtifactCommand(raw);
    if (!request) throw new Refused('That is not a kestrel artifacts request.');
    const stage = request.token ? await this.deps.commandOf(request.token) : null;
    if (request.token && !stage) throw new Refused(COMMAND_ENDED);
    const input = request.input;
    switch (input.op) {
      case 'list': return this.list(input, stage);
      case 'get': return this.get(input, stage);
      case 'put': return this.put(input, stage);
      case 'rm': return this.rm(input, stage);
    }
  }

  // ---- scopes -----------------------------------------------------------------------------------------------------------

  private async factoryNamed(given: string): Promise<ArtifactScope> {
    if (!this.deps.factoriesOn()) throw new Refused(ARTIFACT_WORDS.factoriesOff);
    const word = given.trim().toLowerCase();
    const found = (await this.deps.factories()).find((f) => f.id === given.trim() || f.name.toLowerCase() === word);
    if (!found) throw new Refused(`There is no factory called “${given.trim()}”.`);
    return { kind: 'factory', factory: found.id };
  }

  /** The scope a request names; null for "every scope" (a list outside a stage). In a stage it defaults to the run's factory. */
  private async scopeOf(input: ArtifactCommand, stage: { run: Run } | null, forWrite: boolean): Promise<ArtifactScope | null> {
    if (input.factory) {
      if (stage) throw new Refused('A command stage uses the artifacts of its own run\'s factory; leave out --factory.');
      return this.factoryNamed(input.factory);
    }
    if (input.project) {
      if (stage) throw new Refused('A command stage uses its own run\'s project; write --scope project.');
      const project = await this.deps.projectScope({ name: input.project });
      if (!project) throw new Refused(`There is no project called “${input.project}” on this computer.`);
      return { kind: 'project', project: project.id };
    }
    const word = input.scope?.trim().toLowerCase() ?? '';
    if (word === 'account') return { kind: 'account' };
    if (word === 'project') {
      if (!stage) throw new Refused('Outside a command stage, name the project with --project <name>.');
      const project = await this.deps.projectScope({ id: stage.run.project });
      if (!project) throw new Refused(ARTIFACT_WORDS.noProject);
      return { kind: 'project', project: project.id };
    }
    if (word === 'factory' || (!word && stage)) {
      if (!stage) throw new Refused('Outside a command stage, name the factory with --factory <name>.');
      if (!this.deps.factoriesOn()) throw new Refused(ARTIFACT_WORDS.factoriesOff);
      if (!stage.run.inFactory) throw new Refused(ARTIFACT_WORDS.noFactory);
      return { kind: 'factory', factory: stage.run.inFactory.id };
    }
    if (word) return this.factoryNamed(input.scope!);
    return forWrite ? { kind: 'account' } : null;
  }

  private async named(input: ArtifactCommand, stage: { run: Run } | null): Promise<ArtifactRecord | null> {
    const problem = artifactNameProblem(input.name);
    if (problem) throw new Refused(problem);
    const scope = await this.scopeOf(input, stage, false);
    const key = artifactNameKey(input.name!);
    const factoriesOn = this.deps.factoriesOn();
    const found = (await this.deps.store.list()).filter((r) => !isRemoved(r) && (scope ? sameScope(scope, r.scope) : factoriesOn || r.scope.kind !== 'factory') && artifactNameKey(artifactName(r)) === key);
    if (found.length > 1) {
      const names = await Promise.all(found.map((r) => this.deps.scopeName(r.scope)));
      throw new Refused(`“${input.name!.trim()}” is in more than one scope (${names.join(', ')}). Name the scope with --scope, --project or --factory.`);
    }
    return found[0] ?? null;
  }

  // ---- the operations ---------------------------------------------------------------------------------------------------

  private async list(input: ArtifactCommand, stage: { run: Run } | null): Promise<ArtifactCommandAnswer> {
    const scope = await this.scopeOf(input, stage, false);
    const words = (input.words ?? '').trim().toLowerCase();
    if (words.length > ARTIFACT_WORDS_MAX) throw new Refused(ARTIFACT_WORDS.wordsLong);
    const terms = words.split(/\s+/).filter(Boolean);
    const factoriesOn = this.deps.factoriesOn();
    const records = (await this.deps.store.list())
      .filter((r) => !isRemoved(r) && (scope ? sameScope(scope, r.scope) : factoriesOn || r.scope.kind !== 'factory'))
      .filter((r) => terms.every((t) => `${artifactName(r)} ${artifactDescription(r) ?? ''}`.toLowerCase().includes(t)))
      .sort((a, b) => artifactName(a).localeCompare(artifactName(b)))
      .slice(0, LIST_MAX);
    const names = new Map<string, string>();
    for (const r of records) if (!names.has(scopeKey(r.scope))) names.set(scopeKey(r.scope), await this.deps.scopeName(r.scope));
    return {
      artifacts: records.map((r) => {
        const current = currentVersion(r);
        return {
          name: artifactName(r),
          scope: names.get(scopeKey(r.scope)) ?? '',
          kind: current ? kindLabel(artifactKind(artifactName(r), current.mediaType)) : null,
          current: current ? versionNumber(r, current.id) : null,
          versions: keptVersions(r).length,
          ...(isRunnable(r) ? { mayBeRun: true as const } : {}),
          ...(expiresAt(r) !== null ? { expires: new Date(expiresAt(r)!).toISOString() } : {}),
          ...(current && !this.deps.store.hasBytes(current) ? { notHere: true as const } : {}),
        };
      }),
    };
  }

  private async get(input: ArtifactCommand, stage: { run: Run; stage: string } | null): Promise<ArtifactCommandAnswer> {
    const record = await this.named(input, stage);
    if (!record) return { missing: ARTIFACT_WORDS.notFound(input.name!.trim()) };
    // In a command stage an artifact its run kept is read at the kept version, unless a version is asked for.
    const pinned = !input.version && stage ? Object.values(stage.run.artifacts ?? {}).find((p) => p.artifact === record.id)?.version : undefined;
    const version = pinned ? (keptVersions(record).find((v) => v.id === pinned) ?? null) : findVersion(record, input.version);
    if (!version) return { missing: ARTIFACT_WORDS.versionNotFound(artifactName(record), String(input.version ?? '')) };
    const bytes = await this.deps.store.read(record, version);
    return { name: artifactName(record), version: versionNumber(record, version.id), kind: kindLabel(artifactKind(artifactName(record), version.mediaType)), bytes: bytes.toString('base64') };
  }

  private async put(input: ArtifactCommand, stage: { run: Run; stage: string } | null): Promise<ArtifactCommandAnswer> {
    const problem = artifactNameProblem(input.name);
    if (problem) throw new Refused(problem);
    const description = input.description?.trim();
    if (description && (description.length > ARTIFACT_DESCRIPTION_MAX || /[\r\n]/.test(description))) throw new Refused(ARTIFACT_WORDS.descriptionLong);
    const expiry = artifactExpiryFrom(commandExpiry(input.expires), Date.now());
    if ('problem' in expiry) throw new Refused(expiry.problem);
    const bytes = Buffer.from(input.bytes ?? '', 'base64');
    if (bytes.length > ARTIFACT_VERSION_MAX_BYTES) throw new Refused(ARTIFACT_WORDS.tooLarge(bytes.length));
    const scope = (await this.scopeOf(input, stage, true))!;
    const existing = await this.deps.store.named(scope, input.name!);
    const name = existing ? artifactName(existing) : input.name!.trim();
    const named = await this.deps.namedNow(scope, name);
    const held = existing ? isHeld(existing, named) : named;
    // A run never changes what it may run (section 8): refused outright, with no card.
    if (held && stage) throw new Refused(ARTIFACT_WORDS.heldByRun(name));
    if (held && 'at' in expiry) throw new Refused(ARTIFACT_WORDS.heldExpiry(name));
    const by: ArtifactMaker = stage
      ? { kind: 'run', run: stage.run.id, stage: stage.stage, session: null, title: stage.run.def.name }
      : { kind: 'command', computer: this.deps.computer() };
    const saved = await this.deps.store.save({ scope, name, bytes, ...(description ? { description } : {}), by, keepCurrent: !!existing && held, ...('at' in expiry ? { expires: expiry.at } : {}) });
    const number = versionNumber(saved.record, saved.version.id);
    const scopeWords = await this.deps.scopeName(scope);
    const inUse = currentVersion(saved.record);
    const text = saved.pending
      ? ARTIFACT_WORDS.heldKept(name, number, inUse ? versionNumber(saved.record, inUse.id) : number)
      : `Kept ${name} as ${saved.created ? 'a new artifact' : `version ${number}`} in ${scopeWords}.`;
    return { saved: { name, version: number, scope: scopeWords, created: saved.created, pending: saved.pending }, text };
  }

  private async rm(input: ArtifactCommand, stage: { run: Run } | null): Promise<ArtifactCommandAnswer> {
    const record = await this.named(input, stage);
    if (!record) return { missing: ARTIFACT_WORDS.notFound(input.name!.trim()) };
    // The tool's rule (section 4): only what this run, or `kestrel artifacts` outside a run, made.
    const mine = record.versions.every((v) => (stage ? v.by.kind === 'run' && v.by.run === stage.run.id : v.by.kind === 'command'));
    if (!mine) throw new Refused(ARTIFACT_WORDS.removeNotYours(artifactName(record)));
    await this.deps.store.remove(record.id);
    return { removed: artifactName(record), text: ARTIFACT_WORDS.removed(artifactName(record)) };
  }
}
