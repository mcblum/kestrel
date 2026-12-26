import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { JobRunRow } from '@kestrel/factories';
import { openFrom } from '../components/controls/anchor.ts';
import { newRunId, startJob, type StartKind } from './jobActions.ts';

export function useJobTrial() {
  const [pending, setPending] = useState(false);
  const [optimistic, setOptimistic] = useState<JobRunRow[]>([]);
  const running = useRef(false);

  return {
    pending,
    rows: (saved: JobRunRow[]) => [...optimistic.filter(row => !saved.some(run => run.occurrence === row.occurrence)), ...saved],
    run: async (machine: string, savedJob: () => Promise<string | null>, kind: StartKind = 'test') => {
      if (running.current) return;
      running.current = true;
      setPending(true);
      try {
        const id = await savedJob();
        if (!id) return;
        const runId = newRunId(kind);
        const row: JobRunRow = { occurrence: `t-${runId}`, at: Date.now(), outcome: 'running', computer: machine, sessionId: null, test: kind === 'test' };
        setOptimistic(rows => [row, ...rows]);
        const result = await startJob(id, machine, runId);
        setOptimistic(rows => rows.flatMap(run => run === row ? result ? [{ ...row, sessionId: result.sessionId }] : [] : [run]));
        return id;
      } finally {
        running.current = false;
        setPending(false);
      }
    },
  };
}

/** Starts the job by hand on one of its computers: a menu of them when it has several. */
export function JobStartButton({ label, title, computers, name, disabled, run }: {
  label: string;
  title: string;
  computers: string[];
  name: (id: string) => string;
  disabled?: boolean;
  run: (machine: string) => Promise<void>;
}) {
  const menu = computers.length > 1;
  return <button type="button" className="secondary-button small" title={title} disabled={disabled || !computers.length}
    aria-haspopup={menu ? 'menu' : undefined} onClick={event => {
      if (menu) openFrom(event.currentTarget, computers.map(id => ({ id, label: name(id) })), item => void run(item.id));
      else if (computers[0]) void run(computers[0]);
    }}>{label}{menu && <ChevronDown aria-hidden />}</button>;
}

/** Try job: a test run. */
export function JobTryButton({ changed, ...props }: Omit<Parameters<typeof JobStartButton>[0], 'label' | 'title'> & { changed?: boolean }) {
  return <JobStartButton {...props} label={changed ? 'Save and try' : 'Try job'} title="Starts a test run. It does not change the job’s status." />;
}
