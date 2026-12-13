import { useId, type MouseEventHandler, type ReactNode } from 'react';
import '../styles/page-section.css';

/** A subject and its actions in the page's reading flow. */
export function PageSection({ title, titleId, className, headingAction, onClick, children }: {
  title: ReactNode;
  titleId?: string;
  className?: string;
  headingAction?: ReactNode;
  onClick?: MouseEventHandler<HTMLElement>;
  children: ReactNode;
}) {
  const id = useId();
  return <section className={['page-section', className].filter(Boolean).join(' ')} aria-labelledby={titleId ?? id} onClick={onClick}>
    <header className="page-section-header">
      <h2 id={titleId ?? id}>{title}</h2>
      {headingAction}
    </header>
    {children}
  </section>;
}
