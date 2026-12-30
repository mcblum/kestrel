// The drawn marks of the factory level (design/factories-studio): a factory's, The Nest's, a run's state, and a project
// by its repository key in its own colour (Settings → Colours).
import { memo } from 'react';
import { FolderGit2 } from 'lucide-react';
import type { AgentScope } from '@kestrel/factories';
import { useProjectTint } from '../colours.ts';
import { needsYou, type Status } from './floorModel.ts';
import { projectIdOf, projectNameOf } from './factoryData.ts';

export function FactoryMark() {
  return <svg className="factory-mark" viewBox="0 0 60 60" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round">
    <path d="m5 30 24-14 23 13-24 14z" fill="var(--s-soft)" />
    <path d="m5 30 0 12 23 13 24-14V29M28 43v12" />
    <path d="m16 23 0-10 6-3 6 3v10l-6 4zM16 13l6 4 6-4M22 17v10M33 21V9l5-3 5 3v17l-5 3zM33 9l5 3 5-3M38 12v17" />
    <path d="m10 37 4 2m3 2 4 2m12 3 5-3m4-2 5-3" />
  </svg>;
}

export function NestMark() {
  return <svg className="factory-mark" viewBox="0 0 60 60" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
    <path d="M8 32q7 17 23 17 15-1 22-18M6 29q19 13 47 2M10 36q22 7 42-6M12 30q17 13 36 12M14 42q20 1 35-7M7 35l9 2M48 35l6-5" />
    <path d="M18 33c-2-5 1-15 6-15 5 0 8 11 6 16m0-2c-1-6 3-16 8-15 5 1 7 10 4 15" />
  </svg>;
}

export const Mark = ({ builtIn }: { builtIn?: boolean }) => (builtIn ? <NestMark /> : <FactoryMark />);

/** A state as a row says it; one that waits on the user carries the dot. `words`: said in place of the status's own. */
export function StateWords({ status, words }: { status: Status; words?: string | null }) {
  const waiting = needsYou(status);
  return <span className={`state${waiting ? ' waiting' : ''}`}>{waiting && <i aria-hidden />}{(status === 'Running' || status === 'Stopping') && <i className="working-pulse" aria-hidden />}{words ?? status}</span>;
}

/** A project by its id on this computer, in its colour. */
export const ProjectById = memo(function ProjectById({ id, name }: { id: string | null; name: string }) {
  const tint = useProjectTint(id ?? '');
  return <span className={`project${tint.className}`} style={tint.style}><FolderGit2 aria-hidden />{name}</span>;
});

/** A project by its repository key: the project here with that repository, else the key. */
export function ProjectByKey({ repo, scopes }: { repo: string; scopes: readonly AgentScope[] }) {
  return <ProjectById id={projectIdOf(repo, scopes)} name={projectNameOf(repo, scopes)} />;
}
