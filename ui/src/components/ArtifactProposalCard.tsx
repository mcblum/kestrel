// A held artifact's waiting version (`artifact-proposal`, server artifacts/proposal-kind.ts; the "Script update" specimen
// in design/card-style-guide/, drawn in design/artifacts/): it never holds the agent up. Its name opens the artifact; the
// body says what runs use now and that approving changes future runs only, then the exact change: the diff for text,
// sizes and hashes otherwise. Not now (red, and the secondary button) keeps the version in use; "Use version N" makes the
// new one current. Answered, it leaves one line.
import { memo, useMemo } from 'react';
import { FileTerminal } from 'lucide-react';
import { Diff, Hunk, parseDiff } from 'react-diff-view';
import 'react-diff-view/style/index.css';
import type { Suggestion } from '@kestrel/agent-contract/shared/suggestions';
import { asProposalPayload, PROPOSAL_NOT_NOW, PROPOSAL_USE, proposalLine, type ArtifactProposalPayload } from '@kestrel/server/artifact-proposal';
import { artifactSize } from '@kestrel/agent-contract/shared/artifacts';
import { useCardSubmission } from '../store.ts';
import { suggestionActions } from '../suggestionsApi.ts';
import { artifactOpener } from '../sessionView.ts';
import { InteractionCard } from './InteractionCard.tsx';
import '../styles/artifacts.css';

/** The change itself: react-diff-view's unified view of the diff, or both versions' sizes and hashes. */
export function ArtifactChange({ diff, bytes, from, to }: { diff?: string; bytes?: ArtifactProposalPayload['bytes']; from: number; to: number }) {
  const file = useMemo(() => (diff ? parseDiff(diff)[0] ?? null : null), [diff]);
  if (file) {
    return (
      <div className="diff-wrap artifact-diff" tabIndex={0} role="group" aria-label={`Changes from version ${from} to version ${to}`}>
        <Diff viewType="unified" diffType={file.type} hunks={file.hunks}>{(hunks) => hunks.map((h) => <Hunk key={h.content} hunk={h} />)}</Diff>
      </div>
    );
  }
  if (!bytes) return null;
  return (
    <dl className="artifact-bytes">
      <dt>Version {from}</dt>
      <dd>{artifactSize(bytes.from.size)} · <code>{bytes.from.sha256.slice(0, 16)}</code></dd>
      <dt>Version {to}</dt>
      <dd>{artifactSize(bytes.to.size)} · <code>{bytes.to.sha256.slice(0, 16)}</code></dd>
    </dl>
  );
}

export const ArtifactProposalCard = memo(function ArtifactProposalCard({ sessionId, suggestion }: { sessionId: string; suggestion: Suggestion }) {
  const p = asProposalPayload(suggestion.payload.proposal);
  const submission = useCardSubmission(sessionId, 'suggestion', suggestion.id);
  const busy = !!submission && !submission.sent;
  if (!p) return null;
  const open = artifactOpener(sessionId, p.artifactId, p.name);
  return (
    <InteractionCard
      title={p.name}
      heading={<button type="button" className="artifact-name" title={`Open ${p.name} in a tab`} {...open}>{p.name}</button>}
      icon={<FileTerminal />}
      foldKey={`artifact-proposal:${p.artifactId}:${p.versionId}`}
      label={<><FileTerminal aria-hidden />Script update</>}
      status={{ text: 'Awaiting approval', waiting: true }}
      exitLabel="Not now"
      exitButton={false}
      onExit={() => void suggestionActions.answer(sessionId, suggestion.id, PROPOSAL_NOT_NOW)}
      footer={<>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void suggestionActions.answer(sessionId, suggestion.id, PROPOSAL_NOT_NOW)}>Not now</button>
        <button type="button" className="primary-button" disabled={busy} onClick={() => void suggestionActions.answer(sessionId, suggestion.id, PROPOSAL_USE)}>Use version {p.version}</button>
      </>}
    >
      <div className="artifact-proposal">
        <p>{proposalLine(p)}</p>
        <ArtifactChange diff={p.diff} bytes={p.bytes} from={p.inUse} to={p.version} />
      </div>
    </InteractionCard>
  );
});
