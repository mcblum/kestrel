import { useState } from 'react';
import { conversation, type Moment } from './sample.ts';

export function BearingsReturn({ title, back }: { title: string; back: () => void }) {
  return (
    <button className="link-button" onClick={back}>
      ← Bearings · {title}
    </button>
  );
}
export function ExchangeGuide({ children, active }: { children: React.ReactNode; active: boolean }) {
  return <div className={active ? 'br-guide' : 'br-transcript'}>{children}</div>;
}
export function Exchange({ moment: m, title, back }: { moment: Moment; title: string; back: () => void }) {
  const [guide, setGuide] = useState(true);
  return (
    <div className="page column br-exchange" onScroll={() => setGuide(false)}>
      <BearingsReturn title={title} back={back} />
      <h1>{m.sessionTitle}</h1>
      {m.source === 'archived' && <small>Archived</small>}
      {m.source === 'nearest' && <p>Opened at the nearest message by time.</p>}
      <ExchangeGuide active={guide}>
        <h3>You</h3>
        <p>{conversation.question}</p>
        <h3>Assistant</h3>
        <p>{m.source === 'nearest' ? conversation.nearest : m.quote}</p>
      </ExchangeGuide>
      <div className="br-onward">
        <h3>You</h3>
        <p>{conversation.onward}</p>
      </div>
    </div>
  );
}
