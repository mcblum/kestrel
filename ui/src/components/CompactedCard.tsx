// Where an agent compacted an imported conversation (docs/designs/import.md, section 3, "A compacted
// conversation"): one quiet line, drawn as the import card is, and the summary file opened in a tab by the
// path a `send_file` card's file opens by. On another computer the file is where the session is, said so.
import { memo } from 'react';
import { compactedLine, OPEN_SUMMARY, SUMMARY_CUT } from '@kestrel/server/imported-sessions';
import { AGENT_LABEL, type CompactedCard as Card } from '@kestrel/server/model';
import { openSessionFile } from '../sessionView.ts';
import { HeldElsewhere, useFilesElsewhere } from './HeldElsewhere.tsx';

export const CompactedCard = memo(function CompactedCard({ card, sessionId }: { card: Card; sessionId: string }) {
  const elsewhere = useFilesElsewhere();
  const summary = card.summary;
  return (
    <div className="imported-card compacted-card" role="note">
      <p>
        {compactedLine(AGENT_LABEL[card.agent])}
        {card.cut && <> {SUMMARY_CUT}</>}
      </p>
      {summary && !elsewhere && (
        <p>
          <button type="button" className="file-card-open" title={`Open ${summary.name} in a tab`} onClick={() => openSessionFile(sessionId, summary.path)}>
            {OPEN_SUMMARY}
          </button>
        </p>
      )}
      {summary && elsewhere && <HeldElsewhere names={[summary.name]} machine={elsewhere} pictures={false} />}
    </div>
  );
});
