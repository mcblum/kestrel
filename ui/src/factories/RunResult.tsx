import { reportLabel, resultParts, resultSentences } from './resultParts.ts';

function ReportLine({ text }: { text: string }) {
  const label = reportLabel(text);
  return <div>{label ? <><b>{label}</b>{text.slice(label.length)}</> : text}</div>;
}

function Finding({ text }: { text: string }) {
  const [lead, ...detail] = resultSentences(text);
  return <li><b>{lead}</b>{detail.map((line, i) => <ReportLine key={i} text={line} />)}</li>;
}

export function RunResult({ text }: { text: string }) {
  const { intro, items, closing } = resultParts(text);
  const lines = items.length || intro.length > 240 ? resultSentences(intro) : [intro];
  return <div className="run-summary-text">
    {lines.map((line, i) => <ReportLine key={i} text={line} />)}
    {items.length > 0 && <ol>{items.map((item, i) => <Finding key={i} text={item} />)}</ol>}
    {closing && <div className="result-closing">{resultSentences(closing).map((line, i) => <ReportLine key={i} text={line} />)}</div>}
  </div>;
}
