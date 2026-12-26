// What is said while the account is at Kestrel Connect's limit of runs (components/RoomNotice.tsx): which jobs wait to
// start, or else whose next run could not be registered; null while there is room.
import type { JobsView } from '@kestrel/factories';

export interface RoomWords { title: string; text: string }
type RoomJob = Pick<JobsView[number], 'def' | 'room'>;

const AT_LIMIT = 'Your account has reached its limit of runs on Kestrel Connect';
const NAMED = 3;
function namesOf(jobs: readonly RoomJob[]): string {
  const names = jobs.slice(0, NAMED).map((job) => job.def.name);
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(jobs.length > NAMED ? [...names, `${jobs.length - NAMED} more`] : names);
}

export function jobsRoomWords(jobs: readonly RoomJob[]): RoomWords | null {
  const due = jobs.filter((job) => job.room === 'due');
  if (due.length > 0) {
    return {
      title: `${namesOf(due)} ${due.length === 1 ? 'is' : 'are'} waiting to start`,
      text: `${AT_LIMIT}. Kestrel keeps trying, and a run that finds no room in time is recorded as missed.`,
    };
  }
  const next = jobs.filter((job) => job.room === 'next');
  return next.length === 0 ? null : {
    title: AT_LIMIT, text: next.length === 1
      ? `The next run of ${namesOf(next)} could not be registered yet, so it may have to wait when it is due. Kestrel keeps trying.`
      : `The next runs of ${namesOf(next)} could not be registered yet, so they may have to wait when they are due. Kestrel keeps trying.`,
  };
}

/** For a factory: `arrivals`, something that arrived waits for room; or one of its schedules does. */
export function factoryRoomWords(factory: string, arrivals: readonly string[] | undefined, jobs: readonly RoomJob[] | null): RoomWords | null {
  const scheduled = jobs?.some((job) => job.room !== undefined && job.def.factoryInput?.factory === factory) ?? false;
  if (!scheduled && !arrivals?.includes(factory)) return null;
  return {
    title: AT_LIMIT, text: scheduled
      ? 'What arrives here waits until there is room, and a scheduled run that finds none in time is recorded as missed. Kestrel keeps trying.'
      : 'What arrives here waits until there is room. Kestrel keeps trying, and tells you when something has waited too long.',
  };
}
