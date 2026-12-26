// The account at Kestrel Connect's limit, said where the user looks at jobs and at a factory's inputs. Kestrel tries again
// by itself and the notice goes with the state it is read from, so there is nothing to press.
import { TriangleAlert } from 'lucide-react';
import type { JobsView } from '@kestrel/factories';
import { factoryRoomWords, jobsRoomWords, type RoomWords } from '../factories/roomWords.ts';
import { useApp } from '../store.ts';
import '../styles/computer-settings.css';

function Notice({ words }: { words: RoomWords | null }) {
  return words && <div className="computer-notice warn" role="status"><TriangleAlert aria-hidden /><div><strong>{words.title}</strong><p>{words.text}</p></div></div>;
}

export function JobsRoomNotice({ jobs }: { jobs: JobsView }) {
  return <Notice words={jobsRoomWords(jobs)} />;
}

export function FactoryRoomNotice({ factory }: { factory: string }) {
  const arrivals = useApp((s) => s.workflows?.noRoom);
  const jobs = useApp((s) => s.jobs);
  return <Notice words={factoryRoomWords(factory, arrivals, jobs)} />;
}
