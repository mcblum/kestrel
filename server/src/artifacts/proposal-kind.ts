// The held artifact's card (shared/artifact-proposal.ts): raised by Kestrel only, when a session that is not a stage of a
// run saves a version of an artifact that may be run. "Use version N" is the user's word that makes it the version in
// use; Not now keeps runs on the version in use, and the version can be chosen later from the version picker.
import { Refused } from '@kestrel/agent-contract/refused';
import { instructionsDiff, PROPOSAL_DIFF_MAX } from '../agent-book/propose.ts';
import { artifactKind, artifactName, currentVersion, isTextKind, keptVersions, versionNumber, type ArtifactRecord, type ArtifactVersion } from '@kestrel/agent-contract/shared/artifacts';
import { ARTIFACT_PROPOSAL_KIND, asProposalPayload, PROPOSAL_NOT_NOW, PROPOSAL_USE, proposalAnsweredLine, proposalGone, proposalLine, type ArtifactProposalPayload } from '../shared/artifact-proposal.ts';
import type { Pressed, Proposal, SuggestionKind } from '../suggestions/registry.ts';
import type { ArtifactStore } from './store.ts';

/** The payload for a waiting version: the exact change, against the version in use. */
export async function proposalPayload(store: ArtifactStore, record: ArtifactRecord, waiting: ArtifactVersion, workflows: string[]): Promise<ArtifactProposalPayload | null> {
  const inUse = currentVersion(record);
  if (!inUse || inUse.id === waiting.id) return null;
  const name = artifactName(record);
  const base = { artifactId: record.id, name, versionId: waiting.id, version: versionNumber(record, waiting.id), inUseId: inUse.id, inUse: versionNumber(record, inUse.id), workflows };
  const bytes = { from: { size: inUse.size, sha256: inUse.sha256 }, to: { size: waiting.size, sha256: waiting.sha256 } };
  const textual = isTextKind(artifactKind(name, waiting.mediaType)) && isTextKind(artifactKind(name, inUse.mediaType));
  if (!textual || inUse.size + waiting.size > 4 * PROPOSAL_DIFF_MAX) return { ...base, bytes };
  try {
    const [before, after] = await Promise.all([store.read(record, inUse), store.read(record, waiting)]);
    const diff = await instructionsDiff(before.toString('utf8'), after.toString('utf8'), base.inUse, base.version);
    return diff ? { ...base, diff } : { ...base, bytes };
  } catch {
    // A version not on this computer and not reachable: the sizes and hashes still say what changed.
    return { ...base, bytes };
  }
}

export function artifactProposalKind(deps: { store: ArtifactStore }): SuggestionKind {
  return {
    kind: ARTIFACT_PROPOSAL_KIND,
    kestrelOnly: true,
    dismiss: PROPOSAL_NOT_NOW,
    async propose(_ctx, raw): Promise<Proposal> {
      const p = asProposalPayload(raw.proposal);
      if (!p) return { type: 'refuse', reason: 'That is not a proposed version of an artifact.' };
      return {
        type: 'show',
        draft: {
          title: p.name,
          reason: proposalLine(p),
          payload: { proposal: p },
          buttons: [{ id: PROPOSAL_NOT_NOW, label: 'Not now' }, { id: PROPOSAL_USE, label: `Use version ${p.version}`, primary: true }],
        },
      };
    },
    async press(_ctx, suggestion, button): Promise<Pressed> {
      const p = asProposalPayload(suggestion.payload.proposal);
      if (!p) throw new Refused('That is not a proposed version of an artifact.');
      if (button === PROPOSAL_NOT_NOW) return { state: 'dismissed', line: proposalAnsweredLine(p, false) };
      if (button !== PROPOSAL_USE) throw new Error(`A proposed version has no button "${button}".`);
      await deps.store.setFields(p.artifactId, { current: p.versionId }, (record) => {
        if (!keptVersions(record).some((v) => v.id === p.versionId)) throw new Refused(proposalGone(p.name, p.version));
      });
      return { state: 'answered', line: proposalAnsweredLine(p, true) };
    },
  };
}
