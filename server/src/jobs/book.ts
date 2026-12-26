import { FieldBook, type FieldBookDb } from '../field-book.ts';
import type { JobOccurrence } from '@kestrel/agent-contract/workflows';

export interface JobAnnouncement {
  occ: JobOccurrence;
  generation: number | null;
  schedule: string;
}

/** An occurrence the service had no room for: settled once `until`, the end of its window, has passed (scheduler.ts). */
export interface JobWaiting {
  job: string;
  occ: JobOccurrence;
  until: number;
  schedule: string;
  /** A claim of it was refused for room, not only its announcement. */
  claimed?: true;
}

export class JobsBook extends FieldBook {
  constructor(db: FieldBookDb, clock: () => number = Date.now) {
    super(db, 'jobs.book', clock);
  }

  async announcements(machine: string): Promise<Map<string, JobAnnouncement>> {
    const stored = await this.db.getSetting(`jobs.announced.${machine}`);
    return new Map(stored ? JSON.parse(stored) as [string, JobAnnouncement][] : []);
  }

  async waiting(machine: string): Promise<Map<string, JobWaiting>> {
    const stored = await this.db.getSetting(`jobs.waiting.${machine}`);
    return new Map(stored ? JSON.parse(stored) as [string, JobWaiting][] : []);
  }

  saveWaiting(machine: string, entries: ReadonlyMap<string, JobWaiting>): Promise<void> {
    return this.db.putSetting(`jobs.waiting.${machine}`, JSON.stringify([...entries]));
  }

  saveAnnouncements(machine: string, entries: ReadonlyMap<string, JobAnnouncement>): Promise<void> {
    return this.db.putSetting(`jobs.announced.${machine}`, JSON.stringify([...entries]));
  }
}
