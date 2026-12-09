import type { ReactNode } from 'react';
import { PageHeader } from '../pages/PageHeader.tsx';

export function BearingsFrame({ title, actions, line, views, children }: { title?: string; actions?: ReactNode; line?: ReactNode; views?: ReactNode; children: ReactNode }) {
  return (
    <div className="page column br-page">
      {(title || actions || line) && <PageHeader title={title} actions={actions} line={line} views={views} />}
      {children}
    </div>
  );
}
