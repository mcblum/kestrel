import { useRef, useState } from 'react';
import { ArrowUpRight, ListTree, Play } from 'lucide-react';
import { hasUnassignedWork, isRunning, planWords, type FollowupRow } from '@kestrel/factories';
import { actionClick, openSession, openView } from '../route.ts';
import { call, messageFor, reportRefusal, useApp } from '../store.ts';

type Computer = { id: string | null; name: string };
type Answer = { sessionId: string } | { computers: Computer[] };

export function RunFollowup({ row }: { row: FollowupRow }) {
  const existing = useApp(state => {
    const id = row.runSessionId;
    return id && (state.sessionsById.has(id) || state.workspace?.archived.sessions.some(session => session.id === id)) ? id : null;
  });
  const dialog = useRef<HTMLDialogElement>(null);
  const [computers, setComputers] = useState<Computer[]>([]);
  const [selected, setSelected] = useState<number>(0);
  const [pending, setPending] = useState(false);
  const [computerStatus, setComputerStatus] = useState('');
  const busy = useRef(false);

  async function run(machine?: string | null) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setComputerStatus('');
    try {
      const answer = await call<Answer>('/api/followups/run', { method: 'POST', body: JSON.stringify({ id: row.id, machine }) });
      if ('sessionId' in answer) {
        dialog.current?.close();
        // A list run from now on has a plan, on a page of its own; one already running from before has only its orchestrator.
        if (!existing) openView({ kind: 'followup', id: row.id });
        else if (machine === undefined) setComputerStatus('The selected computer is available.');
      } else {
        setComputers(answer.computers);
        setSelected(0);
        dialog.current?.showModal();
      }
    } catch (error) {
      dialog.current?.close();
      reportRefusal(messageFor(error));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (row.followupArchived) return null;
  if (row.plan) return <button type="button" className="secondary-button small" title={planWords(row.plan)} {...actionClick(newTab => openView({ kind: 'followup', id: row.id }, newTab))}>
    <ListTree aria-hidden />{row.plan.state === 'reviewing' ? 'Reviewing list…' : row.plan.state === 'ready' && isRunning(row.plan) ? 'View run' : 'Open plan'}
  </button>;
  return <>
    {existing ? <button type="button" className="secondary-button small" {...actionClick(newTab => openSession(existing, newTab))}>
      Open orchestrator <ArrowUpRight aria-hidden />
    </button> : <button type="button" className="secondary-button small" disabled={pending || !hasUnassignedWork(row)}
      title="Have an agent review this list and propose a plan. Nothing starts until you confirm it." onClick={() => void run()}><Play aria-hidden />{pending ? 'Starting the review…' : 'Run list'}</button>}
    {existing && row.projectId && hasUnassignedWork(row) &&
      <button type="button" className="secondary-button small" disabled={pending} onClick={() => void run()}>
        {pending ? 'Checking computer…' : 'Check worker computer'}
      </button>}
    {computerStatus && <small role="status">{computerStatus}</small>}
    <dialog ref={dialog} className="fu-run-dialog" aria-label="Where should workers run?" onCancel={event => { if (pending) event.preventDefault(); }}>
      <h3>Where should workers run?</h3>
      <p>The orchestrator stays on this computer. Its task agents will run on the computer you choose.</p>
      <form onSubmit={event => { event.preventDefault(); if (computers[selected]) void run(computers[selected].id); }}>
        {computers.map((computer, index) => <label key={computer.id ?? 'local'}>
          <input type="radio" name="worker-computer" checked={selected === index} onChange={() => setSelected(index)} disabled={pending} />
          {computer.name}
        </label>)}
        <footer>
          <button type="button" className="secondary-button small" disabled={pending} onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="primary-button small" disabled={pending}>{pending ? 'Starting…' : 'Run list'}</button>
        </footer>
      </form>
    </dialog>
  </>;
}
