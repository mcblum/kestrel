import { SummaryCard } from './InlineCard.tsx';
import { createContext, useContext, useEffect, useRef } from 'react';
import { FileText, X } from 'lucide-react';
import type { ReportCard } from '@kestrel/agent-contract/shared/delegation-report';
import type { DelegationReport } from '@kestrel/agent-contract/model';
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

/** The report's first line of text, without its Markdown marks: the summary's quiet line. */
export function reportGist(markdown: string): string {
  const line = markdown.split(/\r\n|\n|\r/).map((l) => l.replace(/^\s*(?:#+|[-*+>]|\d+[.)])\s*/, '').replace(/[*_`~]+/g, '').trim()).find(Boolean) ?? '';
  return line.length > GIST_MAX ? `${line.slice(0, GIST_MAX - 1).trimEnd()}…` : line;
}
const GIST_MAX = 160;

/**
 * A child's report as a summary (design/card-style-guide/inline.md): its title, its first line, and Open (the full
 * report beside the conversation where there is room for it, else the child session). The full Markdown, the
 * delivery details and the child link are behind the chevron, kept apart from the report itself.
 */
export function DelegationReportCard({ report, metadata }: ReportCard) {
  const show = useContext(ReportContext);
  const openChild = opener((newTab) => openSession(report.sessionId, newTab));
  return (
    <SummaryCard className="delegation-report-card" icon={<FileText aria-hidden />} type="Delegation report" status={report.truncated ? { text: 'Cut short' } : undefined}
      subject={report.title} meta={reportGist(report.markdown) || undefined} foldKey={`report:${report.sessionId}`} detailLabel={`Show the report from ${report.title}`}
      action={show
        ? <button type="button" className="secondary-button" onClick={(event) => show({ report, metadata }, event.currentTarget)}>Open report</button>
        : <button type="button" className="secondary-button" aria-label={`Open ${report.title}`} {...openChild}>Open</button>}
      detail={<article className="chat-message delegation-report">
        <ReportMarkdown text={report.markdown} sessionId={report.sessionId} />
        {metadata && <details className="report-details"><summary>Report details</summary><p>{metadata}</p></details>}
        {report.truncated ? <OriginalSession report={report} /> : show && <button type="button" className="link-button" {...openChild}>Open session</button>}
      </article>} />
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
