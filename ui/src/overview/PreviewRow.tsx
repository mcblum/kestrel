// A row of the shared inbox listing on the Overview dashboard: a mark, a title over one line about it, and what stands at
// its end. The whole row opens its session.
import type { ReactNode } from 'react';
import { sessionLink } from './previewParts.ts';

export function PreviewRow({ id, mark, title, line, end }: { id: string; mark: ReactNode; title: string; line: string; end: ReactNode }) {
  return (
    <li className="inbox-row overview-row" data-session={id}>
      <span className="inbox-indicator">{mark}</span>
      <button type="button" className="inbox-open" title={`${title} · ${line}`} {...sessionLink(id)}>
        <strong className="inbox-title">{title}</strong>
        <span className="inbox-meta"><span>{line}</span></span>
      </button>
      <span className="overview-row-end">{end}</span>
    </li>
  );
}
