import type { ReactNode } from 'react';
import { PageHeader } from '../pages/PageHeader.tsx';

export function BearingsFrame({ title, actions, line, children }: { title?: string; actions?: ReactNode; line?: ReactNode; children: ReactNode }) {
  return (
    <div className="page column narrow br-page">
      {(title || actions || line) && <PageHeader title={title} actions={actions} line={line} />}
      {children}
    </div>
  );
}
