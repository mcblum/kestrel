import { FieldBook, type FieldBookDb } from '../field-book.ts';
import type { JobOccurrence } from '@kestrel/agent-contract/shared/job-schedule';

export interface JobAnnouncement {
  occ: JobOccurrence;
  generation: number | null;
  schedule: string;
}

export class JobsBook extends FieldBook {
  constructor(db: FieldBookDb, clock: () => number = Date.now) {
    super(db, 'jobs.book', clock);
  }

  async announcements(machine: string): Promise<Map<string, JobAnnouncement>> {
    const stored = await this.db.getSetting(`jobs.announced.${machine}`);
    return new Map(stored ? JSON.parse(stored) as [string, JobAnnouncement][] : []);
  }

  saveAnnouncements(machine: string, entries: ReadonlyMap<string, JobAnnouncement>): Promise<void> {
    return this.db.putSetting(`jobs.announced.${machine}`, JSON.stringify([...entries]));
  }
}
