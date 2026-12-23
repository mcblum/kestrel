import { memo } from 'react';
import type { ForeignOrigin } from '@kestrel/agent-contract/sessions';
import { carriesOnLines, notCarriedLines } from '@kestrel/imported-sessions';
import type { NotCarried } from '@kestrel/agent-contract/core';
import { tildePath } from '@kestrel/navigation';

const fullDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

export interface ImportedCardProps {
  origin: ForeignOrigin;
  importedAt: number;
  startedAt: number;
  folder?: string | null;
  branch?: string | null;
  notCarried?: NotCarried;
  carriesOn?: { sessionId: string; title: string };
  cutMessages?: number;
}

export const ImportedCard = memo(function ImportedCard({ origin, importedAt, startedAt, folder, branch, notCarried, carriesOn, cutMessages }: ImportedCardProps) {
  const sameYear = new Date(startedAt).getFullYear() === new Date(importedAt).getFullYear();
  return (
    <div className="imported-card" role="note">
      <p>Imported from {origin} to Kestrel · {fullDate.format(importedAt)}</p>
      <p>Started {(sameYear ? shortDate : fullDate).format(startedAt)}{folder && <> in {tildePath(folder)}</>}{branch && <> on branch <code>{branch}</code></>}.</p>
      {[...(carriesOn ? carriesOnLines(carriesOn.title, cutMessages) : []), ...notCarriedLines(notCarried)].map((line) => <p key={line}>{line}</p>)}
    </div>
  );
});
