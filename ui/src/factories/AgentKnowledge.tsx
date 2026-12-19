// An agent's Knowledge tab: its instructions (read, or edited as a draft under the page's Save bar), what done means,
// and its lessons (AgentLessons.tsx).
import type { ReactNode } from 'react';
import { BookOpen, Pencil } from 'lucide-react';
import { AGENT_INSTRUCTIONS_MAX } from '@kestrel/agent-contract/shared/account-agents';

interface Props {
  name: string;
  project?: boolean;
  version: number;
  text: string;
  editing: boolean;
  edit: () => void;
  change: (text: string) => void;
  done: string;
  changeDone: (done: string) => void;
  lessons: ReactNode;
}

export function AgentKnowledge({ name, project, version, text, editing, edit, change, done, changeDone, lessons }: Props) {
  return <>
    <section>
      <div className="agent-section"><h2><BookOpen aria-hidden />{project ? 'Your instructions' : 'Instructions'}</h2><span className="version-tag">v{version}</span><div className="space" />{!editing && <button type="button" className="secondary-button small" onClick={edit}><Pencil aria-hidden />Edit</button>}</div>
      {project && <p>Your preferences for how the agent works are saved with your account. Edit them here on any of your computers.</p>}
      <div className="instruction-paper">{editing
        ? <><textarea autoFocus={!project} aria-label="Agent instructions" maxLength={AGENT_INSTRUCTIONS_MAX} value={text} onChange={(e) => change(e.target.value)} /><small>{text.length.toLocaleString()} / {AGENT_INSTRUCTIONS_MAX.toLocaleString()} characters</small></>
        : text ? text.split('\n\n').map((p, i) => <p key={i}>{p}</p>)
        : <><h3>Teach {name} its first instructions</h3><p>Edit to write them. Its instructions will appear here for you to review.</p></>}
      </div>
      <label className="agent-criterion"><b>What done means</b>
        <textarea rows={2} value={done} placeholder="Describe the result this agent should hand over." onChange={(e) => changeDone(e.target.value)} />
      </label>
    </section>
    {lessons}
  </>;
}
