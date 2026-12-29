import { useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, ListTree, Play } from 'lucide-react';
import { hasUnassignedWork, isRunning, planWords, type FollowupRow } from '@kestrel/factories';
import { actionClick, openSession, openView } from '../route.ts';
import { SplitButton } from '../components/SplitButton.tsx';
import { useOtherComputers } from '../startComputers.ts';
import { call, messageFor, reportRefusal, useApp } from '../store.ts';

type Computer = { id: string | null; name: string };
type Answer = { sessionId: string } | { computers: Computer[] };

/** How the run is to go, in the user's words (null: their default), and what to do once it was taken. */
interface Asked {
  instructions: string | null;
  /** The other computer that is to run the list, its orchestrator there; null for this one. */
  on: string | null;
  taken: () => void;
}

/** Has a list reviewed and run; where its workers run is asked first when there is a choice. */
export interface ListRun {
  run: (machine?: string | null, asked?: Asked) => Promise<void>;
  pending: boolean;
  computerStatus: string;
  /** Asks for the computer; drawn wherever `run` is. */
  dialog: ReactNode;
}

const useOrchestrator = (row: FollowupRow): string | null => useApp(state => {
  const id = row.runSessionId;
  return id && (state.sessionsById.has(id) || state.workspace?.archived.sessions.some(session => session.id === id)) ? id : null;
});

export function useListRun(row: FollowupRow): ListRun {
  const existing = useOrchestrator(row);
  const dialog = useRef<HTMLDialogElement>(null);
  const [computers, setComputers] = useState<Computer[]>([]);
  const [selected, setSelected] = useState<number>(0);
  const [pending, setPending] = useState(false);
  const [computerStatus, setComputerStatus] = useState('');
  const busy = useRef(false);
  // What the run was asked with, for when the computer is chosen.
  const words = useRef<Asked | undefined>(undefined);

  async function run(machine?: string | null, asked?: Asked): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    words.current = asked;
    setPending(true);
    setComputerStatus('');
    try {
      const answer = await call<Answer>('/api/followups/run', { method: 'POST', body: JSON.stringify({ id: row.id, machine, ...(asked?.instructions ? { instructions: asked.instructions } : {}), ...(asked?.on ? { on: asked.on } : {}) }) });
      if ('sessionId' in answer) {
        dialog.current?.close();
        asked?.taken();
        // A list run from now on has a plan, on a page of its own; one already running from before has only its orchestrator.
        if (!existing) openView({ kind: 'followup', id: row.id });
        else if (machine === undefined) setComputerStatus('The selected computer is available.');
        return;
      }
      setComputers(answer.computers);
      setSelected(0);
      dialog.current?.showModal();
    } catch (error) {
      dialog.current?.close();
      reportRefusal(messageFor(error));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return { run, pending, computerStatus, dialog: <dialog ref={dialog} className="fu-run-dialog" aria-label="Where should workers run?" onCancel={event => { if (pending) event.preventDefault(); }}>
    <h3>Where should workers run?</h3>
    <p>The orchestrator stays on this computer. Its task agents will run on the computer you choose.</p>
    <form onSubmit={event => { event.preventDefault(); if (computers[selected]) void run(computers[selected].id, words.current); }}>
      {computers.map((computer, index) => <label key={computer.id ?? 'local'}>
        <input type="radio" name="worker-computer" checked={selected === index} onChange={() => setSelected(index)} disabled={pending} />
        {computer.name}
      </label>)}
      <footer>
        <button type="button" className="secondary-button small" disabled={pending} onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="submit" className="primary-button small" disabled={pending}>{pending ? 'Starting…' : 'Run list'}</button>
      </footer>
    </form>
  </dialog> };
}

export function RunFollowup({ row }: { row: FollowupRow }) {
  const existing = useOrchestrator(row);
  const { run, pending, computerStatus, dialog } = useListRun(row);
  const hasOthers = (useOtherComputers()?.length ?? 0) > 0;

  if (row.followupArchived) return null;
  if (row.plan) return <button type="button" className="secondary-button small" title={planWords(row.plan)} {...actionClick(newTab => openView({ kind: 'followup', id: row.id }, newTab))}>
    <ListTree aria-hidden />{row.plan.state === 'reviewing' ? 'Reviewing list…' : row.plan.state === 'ready' && isRunning(row.plan) ? 'View run' : 'Open plan'}
  </button>;
  return <>
    {existing ? <button type="button" className="secondary-button small" {...actionClick(newTab => openSession(existing, newTab))}>
      Open orchestrator <ArrowUpRight aria-hidden />
    </button> : <SplitButton disabled={pending || !hasUnassignedWork(row)}
      title="Have an agent review this list and propose a plan. Nothing starts until you confirm it." onClick={() => void run()}
      menu={{ label: 'More ways to run this list', disabled: pending || !hasUnassignedWork(row), items: [{ id: 'instructions', label: hasOthers ? 'Choose computer and instructions…' : 'Run with instructions…' }], onPick: () => openView({ kind: 'followup', id: row.id }) }}><Play aria-hidden />{pending ? 'Starting the review…' : 'Run list'}</SplitButton>}
    {existing && row.projectId && hasUnassignedWork(row) &&
      <button type="button" className="secondary-button small" disabled={pending} onClick={() => void run()}>
        {pending ? 'Checking computer…' : 'Check worker computer'}
      </button>}
    {computerStatus && <small role="status">{computerStatus}</small>}
    {dialog}
  </>;
}
