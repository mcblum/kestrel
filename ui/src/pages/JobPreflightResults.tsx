import { Listing } from '../components/Listing.tsx';
import type { ReactNode } from 'react';
import type { PreflightResults } from './jobActions.ts';

export function JobPreflightResults({ results, computers, name, action }: {
  action: ReactNode;
  results: PreflightResults | null;
  computers: string[];
  name: (id: string) => string;
}) {
  const checks = [...new Set(results?.flatMap(result => result.lines.map(line => line.check)) ?? [])];
  if (!checks.length) return <div className="empty job-empty"><span>No pre-flight results yet.</span>{action}</div>;
  return <>
    {action}
    <Listing>
    <thead><tr><th scope="col">Check</th>{computers.map(id => <th scope="col" key={id}>{name(id)}</th>)}</tr></thead>
    <tbody>{checks.map(check => <tr key={check}><th scope="row">{check}</th>{computers.map(id => {
      const line = results?.find(result => result.machine === id)?.lines.find(line => line.check === check);
      return <td key={id}>{line ? <><span className={line.ok ? 'job-ok' : 'job-error'} aria-hidden>● </span>
        {line.ok ? 'Passed' : 'Failed'}<small>{line.detail}</small></> : '—'}</td>;
    })}</tr>)}</tbody>
  </Listing>
  </>;
}
