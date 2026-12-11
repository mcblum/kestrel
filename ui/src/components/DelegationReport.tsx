import { InteractionCard } from './InteractionCard.tsx';
import { createContext, useContext, useEffect, useRef } from 'react';
import { FileText, X } from 'lucide-react';
import type { ReportCard } from '@kestrel/server/delegation-report';
import type { DelegationReport } from '@kestrel/server/model';
import { PREVIEW_LINES } from '@kestrel/server/message-preview';
import { useMachineName } from '../machines.ts';
import { useApp } from '../store.ts';
import { FilesElsewhere } from './HeldElsewhere.tsx';
import { openSession, opener } from '../route.ts';
import { Markdown } from './Markdown.tsx';
import '../styles/delegation-report.css';

export const ReportContext = createContext<((view: ReportCard, trigger: HTMLButtonElement) => void) | null>(null);

function OriginalSession({ report }: { report: DelegationReport }) {
  return (
    <div className="report-cut">
      <span>This report was truncated.</span>
      <button type="button" className="link-button" {...opener((newTab) => openSession(report.sessionId, newTab))}>
        Open original session
      </button>
    </div>
  );
}

function ReportMarkdown({ sessionId, text }: { sessionId: string; text: string }) {
  const runsOn = useApp((state) => state.sessionsById.get(sessionId)?.runsOn);
  const machine = useMachineName(runsOn);
  return (
    <FilesElsewhere.Provider value={machine}>
      <div className="chat-text prose"><Markdown text={text} sessionId={sessionId} /></div>
    </FilesElsewhere.Provider>
  );
}

export function DelegationReportCard({ report, metadata }: ReportCard) {
  const show = useContext(ReportContext);
  const preview = report.markdown.split(/\r\n|\n|\r/, PREVIEW_LINES).join('\n');
  return (
    <InteractionCard title={report.title} icon={<FileText />} foldKey="report" label={<span className="interaction-card-label-icon"><FileText aria-hidden /> Delegation report</span>} acknowledge={!show && !metadata && !report.truncated}><article className="chat-message delegation-report">
      <ReportMarkdown text={show ? preview : report.markdown} sessionId={report.sessionId} />
      {metadata && <details className="report-details"><summary>Report details</summary><p>{metadata}</p></details>}
      {show && <button type="button" className="link-button" onClick={(event) => show({ report, metadata }, event.currentTarget)}>Open full report</button>}
      {report.truncated && <OriginalSession report={report} />}
    </article></InteractionCard>
  );
}

export function DelegationReportPane({ view: { report, metadata }, onClose }: { view: ReportCard; onClose: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [report]);
  return (
    <div className="aside-pane" role="region" aria-label={`Report from ${report.title}`}>
      <div className="pane-head">
        <FileText className="aside-pane-icon" aria-hidden />
        <h2 className="pane-head-name report-heading" ref={heading} tabIndex={-1}>{report.title}</h2>
        <button type="button" className="copy-button pane-close" aria-label="Close report" onClick={onClose}><X aria-hidden /></button>
      </div>
      <div className="aside-pane-body">
        <ReportMarkdown text={report.markdown} sessionId={report.sessionId} />
        {metadata && <details className="report-details"><summary>Report details</summary><p>{metadata}</p></details>}
        {report.truncated && <OriginalSession report={report} />}
      </div>
    </div>
  );
}
