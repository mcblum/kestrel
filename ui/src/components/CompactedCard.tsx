// Where an agent compacted an imported conversation (docs/designs/import.md, section 3, "A compacted
// conversation"): a summary (design/card-style-guide/inline.md) saying who compacted it and that the earlier
// messages were not brought in, with the summary file opened in a tab by the path a `send_file` card's file opens
// by. On another computer the file is where the session is, said so.
import { memo } from 'react';
import { Archive } from 'lucide-react';
import { compactedLine, OPEN_SUMMARY, SUMMARY_CUT } from '@kestrel/server/imported-sessions';
import { AGENT_LABEL, type CompactedCard as Card } from '@kestrel/agent-contract/model';
import { fileOpener } from '../sessionView.ts';
import { HeldElsewhere, useFilesElsewhere } from './HeldElsewhere.tsx';
import { SummaryCard } from './InlineCard.tsx';

export const CompactedCard = memo(function CompactedCard({ card, sessionId }: { card: Card; sessionId: string }) {
  const elsewhere = useFilesElsewhere();
  const summary = card.summary;
  return (
    <SummaryCard className="compacted-card" role="note" icon={<Archive aria-hidden />} type="Compacted" status={{ text: AGENT_LABEL[card.agent] }}
      subject="Compaction summary"
      meta={<>{compactedLine(AGENT_LABEL[card.agent])}{card.cut && <> {SUMMARY_CUT}</>}{summary && elsewhere && <HeldElsewhere names={[summary.name]} machine={elsewhere} pictures={false} />}</>}
      action={summary && !elsewhere && (
        <button type="button" className="secondary-button" title={`Open ${summary.name} in a tab`} {...fileOpener(sessionId, summary.path)}>
          {OPEN_SUMMARY}
        </button>
      )} />
  );
});
