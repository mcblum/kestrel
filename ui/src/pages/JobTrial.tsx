import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { JobRunRow } from '@kestrel/server/jobs';
import { openFrom } from '../components/controls/anchor.ts';
import { act, call } from '../store.ts';
import { jobPath, jsonBody } from './jobActions.ts';

export function useJobTrial() {
  const [pending, setPending] = useState(false);
  const [optimistic, setOptimistic] = useState<JobRunRow[]>([]);
  const running = useRef(false);

  return {
    pending,
    rows: (saved: JobRunRow[]) => [...optimistic.filter(row => !saved.some(run => run.occurrence === row.occurrence)), ...saved],
    run: async (machine: string, savedJob: () => Promise<string | null>) => {
      if (running.current) return;
      running.current = true;
      setPending(true);
      try {
        const id = await savedJob();
        if (!id) return;
        const runId = crypto.randomUUID();
        const row: JobRunRow = { occurrence: `t-${runId}`, at: Date.now(), outcome: 'running', computer: machine, sessionId: null, test: true };
        setOptimistic(rows => [row, ...rows]);
        const result = await act(() => call<{ sessionId: string }>(`${jobPath(id)}/run`, jsonBody('POST', { machine, runId })));
        setOptimistic(rows => rows.flatMap(run => run === row ? result ? [{ ...row, sessionId: result.sessionId }] : [] : [run]));
        return id;
      } finally {
        running.current = false;
        setPending(false);
      }
    },
  };
}

export function JobTryButton({ computers, name, disabled, changed, run }: {
  computers: string[];
  name: (id: string) => string;
  disabled?: boolean;
  changed?: boolean;
  run: (machine: string) => Promise<void>;
}) {
  const menu = computers.length > 1;
  return <button type="button" className="secondary-button small" disabled={disabled || !computers.length}
    aria-haspopup={menu ? 'menu' : undefined} onClick={event => {
      if (menu) openFrom(event.currentTarget, computers.map(id => ({ id, label: name(id) })), item => void run(item.id));
      else if (computers[0]) void run(computers[0]);
    }}>{changed ? 'Save and try' : 'Try job'}{menu && <ChevronDown aria-hidden />}</button>;
}
