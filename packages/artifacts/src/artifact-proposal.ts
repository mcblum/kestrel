// The card a held artifact's waiting version raises (docs/designs/kestrel-artifacts.md, sections 8 and 10; the "Script
// update" specimen in design/card-style-guide/): it never holds the agent up, shows the exact change against the version
// in use (the diff for text; sizes and hashes otherwise), and offers Not now and "Use version N", never "always". Pure,
// shared with the window.

export const ARTIFACT_PROPOSAL_KIND = 'artifact-proposal';
export const PROPOSAL_USE = 'use';
export const PROPOSAL_NOT_NOW = 'deny';

export interface ArtifactProposalPayload {
  artifactId: string;
  name: string;
  /** The waiting version, by id and number. */
  versionId: string;
  version: number;
  /** The version runs use now. */
  inUseId: string;
  inUse: number;
  /** The workflows that run it, by name ("Release checks"). */
  workflows: string[];
  /** For text: the unified diff from the version in use to the waiting one; '' when it is too large to show. */
  diff?: string;
  /** For anything else, or a diff too large: sizes and SHA-256 of both. */
  bytes?: { from: { size: number; sha256: string }; to: { size: number; sha256: string } };
}

export const asProposalPayload = (raw: unknown): ArtifactProposalPayload | null => {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<ArtifactProposalPayload>;
  return typeof p.artifactId === 'string' && typeof p.name === 'string' && typeof p.versionId === 'string' && typeof p.version === 'number' && typeof p.inUseId === 'string' && typeof p.inUse === 'number'
    ? { ...p, workflows: Array.isArray(p.workflows) ? p.workflows.filter((w): w is string => typeof w === 'string') : [] } as ArtifactProposalPayload
    : null;
};

/** "Release checks uses version 2. Approving version 3 changes future runs only." */
export function proposalLine(p: Pick<ArtifactProposalPayload, 'workflows' | 'inUse' | 'version'>): string {
  const who = p.workflows.length === 0 ? 'Runs use' : p.workflows.length === 1 ? `${p.workflows[0]} uses` : `${p.workflows.slice(0, -1).join(', ')} and ${p.workflows[p.workflows.length - 1]} use`;
  return `${who} version ${p.inUse}. Approving version ${p.version} changes future runs only.`;
}

/** The line an answered card leaves. */
export const proposalAnsweredLine = (p: Pick<ArtifactProposalPayload, 'name' | 'version' | 'inUse'>, used: boolean): string =>
  used ? `${p.name} · Version ${p.version} approved for future runs` : `${p.name} · Kept version ${p.inUse} for future runs`;

/** The refusal when the version is no longer there to choose. */
export const proposalGone = (name: string, version: number): string => `Version ${version} of ${name} is no longer kept, so it cannot be used.`;
