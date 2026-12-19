// An artifact saved in the conversation (docs/designs/kestrel-artifacts.md, sections 7 and 10; the specimens in
// design/card-style-guide/): its kind, size and version above the name, the name opening it in a tab of the session's
// strip, and a preview of the version (the start of a Markdown report, the first lines of code, a picture). A later
// save of the same artifact refreshes this card and leaves one line, `ArtifactReceiptRow`, where it happened.
import { memo } from 'react';
import { Check, FileText } from 'lucide-react';
import { artifactSize, kindLabel, receiptLine, type ArtifactCard, type ArtifactReceipt } from '@kestrel/agent-contract/shared/artifacts';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { artifactOpener } from '../sessionView.ts';
import { CardRow } from './InlineCard.tsx';
import { InteractionCard } from './InteractionCard.tsx';
import { Markdown } from './Markdown.tsx';
import { useBlobUrl } from './useBlobUrl.ts';
import '../styles/artifacts.css';

const session = (id: string) => `/api/sessions/${encodeURIComponent(id)}`;
export const artifactPath = (sessionId: string, artifactId: string, versionId?: string) =>
  `${session(sessionId)}/artifacts/${encodeURIComponent(artifactId)}${versionId ? `/${encodeURIComponent(versionId)}` : ''}`;

const asPreview = (raw: unknown): Sourced<string | null> => {
  const text = raw && typeof raw === 'object' ? (raw as { text?: unknown }).text : null;
  return ready(typeof text === 'string' ? text : null);
};
/** A version never changes: its preview, once read, is not asked for again. */
const always = () => true;

/** "Markdown · 4 KB · Version 3", the card's status line. */
export const artifactStatus = (card: Pick<ArtifactCard, 'kind' | 'size' | 'version'>): string => `${kindLabel(card.kind)} · ${artifactSize(card.size)} · Version ${card.version}`;

function Preview({ card, sessionId }: { card: ArtifactCard; sessionId: string }) {
  const textual = card.kind === 'markdown' || card.kind === 'code' || card.kind === 'text';
  const preview = useResource(textual ? `${artifactPath(sessionId, card.artifactId, card.versionId)}/preview` : null, asPreview, '', always).value;
  if (card.kind === 'image' || card.kind === 'svg') return <PicturePreview card={card} sessionId={sessionId} />;
  if (!textual || preview.state !== 'ready' || !preview.value) return null;
  if (card.kind === 'markdown') return <div className="prose artifact-preview"><Markdown text={preview.value} /></div>;
  return <pre className="artifact-preview artifact-preview-code"><code>{preview.value}</code></pre>;
}

function PicturePreview({ card, sessionId }: { card: ArtifactCard; sessionId: string }) {
  const { url } = useBlobUrl(sessionId, 'artifact', `${card.artifactId}/${card.versionId}`);
  return url ? <img className="artifact-picture" src={url} alt={card.name} draggable={false} /> : null;
}

export const ArtifactCardShell = memo(function ArtifactCardShell({ card, sessionId }: { card: ArtifactCard; sessionId: string }) {
  const open = artifactOpener(sessionId, card.artifactId, card.name);
  return (
    <InteractionCard
      title={card.name}
      heading={<button type="button" className="artifact-name" title={`Open ${card.name} in a tab`} {...open}>{card.name}</button>}
      icon={<FileText />}
      foldKey={`artifact:${card.artifactId}`}
      label={<><FileText aria-hidden />Artifact</>}
      status={card.pending ? { text: `${artifactStatus(card)} · Not in use yet`, waiting: true } : { text: artifactStatus(card) }}
    >
      <Preview card={card} sessionId={sessionId} />
    </InteractionCard>
  );
});

/** The one line a later save of the same artifact leaves where it happened. */
export function ArtifactReceiptRow({ receipt }: { receipt: ArtifactReceipt }) {
  return <CardRow foldKey={`artifact-receipt:${receipt.artifactId}:${receipt.version}`} icon={<Check />} summary={receiptLine(receipt)} />;
}
