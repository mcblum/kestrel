// Ending a command whose parent, the command helper, is gone (command-helper.ts). A process id alone does not say which
// process it is: once a process ends its id may be given to another. So the helper marks each command as it starts it,
// while the id is certainly the command's, and nothing here is signalled that is not shown to be that same process.
//
// Linux gives that proof: when the process started, from /proc. Elsewhere nothing Node or `ps` offers does (a start in
// whole seconds could be another process's), so nothing is signalled there: it is only looked at whether the process is
// gone, and one that is not is said to be maybe still running. On Windows the system ends a helper's direct children
// with it (Node puts them in a job that is closed with the helper).
import { readFileSync } from 'node:fs';

/** A command as its helper marked it when it started. */
export interface ProcessMark {
  pid: number;
  /** Linux: its start as /proc gives it, read before the process could have been reaped. */
  start?: string;
}

/** `gone`: it ended, whoever has its id now. `unsure`: a process has the id, and it is not known whether it is this one. */
export type Seen = 'same' | 'gone' | 'unsure';

/** What ending needs from the system; tests pass their own. */
export interface OrphanSystem {
  see(mark: ProcessMark): Promise<Seen>;
  /** `refused`: any failure but the process not being there. Signal 0 only asks. */
  signal(pid: number, signal: NodeJS.Signals | 0): 'sent' | 'gone' | 'refused';
}

export const GRACE_MS = 3_000;
const LOOK_MS = 50;
/** How long a process that was sent SIGKILL may take to go. */
const KILLED_MS = 1_000;

function signal(pid: number, what: NodeJS.Signals | 0): 'sent' | 'gone' | 'refused' {
  try {
    process.kill(pid, what);
    return 'sent';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'gone' : 'refused';
  }
}

/** By /proc: the start is the twentieth field after the program's name, which may hold spaces and brackets. */
function seenInProc({ pid, start }: ProcessMark): Seen {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'latin1');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[0] === 'Z' || fields[0] === 'X' || fields[19] !== start ? 'gone' : 'same';
  } catch {
    // A process of another user may be hidden there.
    return signal(pid, 0) === 'gone' ? 'gone' : 'unsure';
  }
}

const system: OrphanSystem = {
  see: async (mark) => (mark.start !== undefined ? seenInProc(mark) : signal(mark.pid, 0) === 'gone' ? 'gone' : 'unsure'),
  signal,
};

const wait = () => new Promise((resolve) => setTimeout(resolve, LOOK_MS));

/** Ends it, SIGTERM and then SIGKILL, when it is shown to be the command, and answers whether it is certainly gone. */
export async function endOrphan(mark: ProcessMark, sys: OrphanSystem = system): Promise<boolean> {
  const goneWithin = async (ms: number): Promise<boolean> => {
    for (const until = Date.now() + ms; ; await wait()) {
      if (sys.signal(mark.pid, 0) === 'gone') return true;
      // Costs a read there, and sees a process that ended but was not reaped.
      if (mark.start !== undefined && (await sys.see(mark)) === 'gone') return true;
      if (Date.now() >= until) return false;
    }
  };
  for (const [name, ms] of [['SIGTERM', GRACE_MS], ['SIGKILL', KILLED_MS]] as const) {
    const seen = await sys.see(mark);
    if (seen === 'gone') return true;
    if (seen === 'same' && sys.signal(mark.pid, name) === 'gone') return true;
    // Not ours to signal, or refused: it may still end by itself.
    if (await goneWithin(ms)) return true;
  }
  return (await sys.see(mark)) === 'gone';
}
