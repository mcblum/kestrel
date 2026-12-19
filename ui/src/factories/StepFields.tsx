// The parameters of a pre-made step (shared/workflow-steps.ts), edited with the workflow editor's own fields: a channel,
// a ticket move or the ticket to create, a request label, a wait, a store record. Nothing of its own to look at: the
// same labelled inputs and selects every other stage parameter uses.
import { CREATE_SOURCES, isStepAction, TICKET_MOVES, type StepParams } from '@kestrel/agent-contract/shared/workflow-steps';
import type { ActionDoes } from '@kestrel/agent-contract/shared/workflow';
import { Input, Pick } from './WorkflowFields.tsx';

const SOURCE_LABEL: Record<string, string> = { gitlab: 'GitLab', github: 'GitHub', jira: 'Jira', linear: 'Linear' };
const MOVE_LABEL: Record<string, string> = { 'in-progress': 'In progress', 'in-review': 'In review' };

/** "field: text" lines, one per field written. */
const writeText = (write: Record<string, string> | undefined): string => Object.entries(write ?? {}).map(([k, v]) => `${k}: ${v}`).join('\n');
function writeOf(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf(':');
    if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

export function StepFields({ does, set }: { does: ActionDoes; set: (does: ActionDoes) => void }) {
  if (!isStepAction(does.action)) return null;
  const put = (change: Partial<StepParams>) => {
    const next = { ...does, ...change } as Record<string, unknown>;
    for (const key of Object.keys(next)) if (next[key] === undefined || next[key] === '') delete next[key];
    set(next as unknown as ActionDoes);
  };
  switch (does.action) {
    case 'notify':
      return <div className="wf-fields"><Input label="Channel (Kestrel, or an account channel from Settings → Notifications)" path="does.channel" value={does.channel ?? ''} set={channel => put({ channel })} /></div>;
    case 'propose-ticket-move':
      return <div className="wf-fields">
        <Pick label="Move to" path="does.to" value={does.to ?? ''} choices={TICKET_MOVES.map(to => [to, MOVE_LABEL[to]!])} set={to => put({ to: to as StepParams['to'] })} />
        <Input label="Ticket (the run's own when empty)" path="does.ticket" value={does.ticket ?? ''} set={ticket => put({ ticket })} />
      </div>;
    case 'ticket-comment':
      return <div className="wf-fields"><Input label="Ticket (the run's own when empty)" path="does.ticket" value={does.ticket ?? ''} set={ticket => put({ ticket })} /></div>;
    case 'create-ticket':
      return <div className="wf-fields">
        <Pick label="Tracker" path="does.source" value={does.source ?? ''} choices={CREATE_SOURCES.map(source => [source, SOURCE_LABEL[source]!])} set={source => put({ source: source as StepParams['source'] })} />
        <Input label="In (project, owner/repo or team key)" path="does.in" value={does.in ?? ''} set={value => put({ in: value })} />
        <Input label="Title" path="does.title" value={does.title ?? ''} set={title => put({ title })} />
      </div>;
    case 'request-label':
      return <div className="wf-fields"><Input label="Label" path="does.label" value={does.label ?? ''} set={label => put({ label })} /></div>;
    case 'wait': {
      const byTime = does.until !== undefined;
      return <div className="wf-fields">
        <Pick label="Wait" value={byTime ? 'until' : 'minutes'} choices={[[ 'minutes', 'For a time' ], [ 'until', 'Until a time' ]]}
          set={mode => put(mode === 'until' ? { minutes: undefined, until: '09:00', zone: Intl.DateTimeFormat().resolvedOptions().timeZone } : { until: undefined, zone: undefined, minutes: 60 })} />
        {byTime ? <>
          <Input label="Until (HH:MM or YYYY-MM-DDTHH:MM)" path="does.until" value={does.until ?? ''} set={until => put({ until })} />
          <Input label="Time zone" path="does.zone" value={does.zone ?? ''} set={zone => put({ zone })} />
        </> : <Input label="Minutes" path="does.minutes" value={String(does.minutes ?? '')} set={minutes => put({ minutes: minutes ? Number(minutes) : undefined })} />}
      </div>;
    }
    case 'store':
      return <div className="wf-fields">
        <Input label="Collection" path="does.collection" value={does.collection ?? ''} set={collection => put({ collection })} />
        <Input label="Record id" path="does.id" value={does.id ?? ''} set={id => put({ id })} />
        <Input label="Write (one “field: text” a line)" path="does.write" multiline value={writeText(does.write)} set={text => put({ write: writeOf(text) })} />
        <Input label="Read (fields, comma separated)" path="does.read" value={(does.read ?? []).join(', ')} set={text => put({ read: text.split(',').map(f => f.trim()).filter(Boolean) })} />
      </div>;
    default:
      return null;
  }
}
