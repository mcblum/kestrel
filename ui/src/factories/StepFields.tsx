// The parameters of a pre-made step (shared/workflow-steps.ts), edited with the workflow editor's own fields: a channel
// (and what a PagerDuty one does), a ticket move or the ticket to create, a request label, a wait, a store record, a followup. Nothing of its own to look at: the
// same labelled inputs and selects every other stage parameter uses.
import { CREATE_SOURCES, isStepAction, PAGER_DEFAULT_SEVERITY, PAGER_KIND, PAGER_SEVERITIES, pagerFieldsOf, TICKET_MOVES, type PagerSeverity, type StepParams } from '@kestrel/agent-contract/workflows';
import type { ActionDoes } from '@kestrel/agent-contract/workflows';
import { useState, type ReactNode } from 'react';
import { useNotifyChannels } from './agentsData.ts';
import { Input, Pick, type Choice } from './WorkflowFields.tsx';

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

const readText = (read: readonly string[] | undefined): string => (read ?? []).join(', ');
const readOf = (text: string): string[] => text.split(',').map(f => f.trim()).filter(Boolean);

/** A field typed as text and kept as a value: what is typed stays as typed while it still says that value, so a half-written line is not lost. */
function TextOf<T>({ label, path, value, words, read, set, multiline }: { label: string; path: string; value: T; words: (value: T) => string; read: (text: string) => T; set: (value: T) => void; multiline?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed !== null && words(read(typed)) === words(value) ? typed : words(value);
  return <Input label={label} path={path} {...(multiline ? { multiline } : {})} value={shown} set={text => { setTyped(text); set(read(text)); }} />;
}

/** What a step of a stage's own does is edited under `does`; a step after one under its place, with its action and its time beside the first fields. */
interface Around { path?: string; lead?: ReactNode; after?: ReactNode }

const SEVERITY_LABEL: Record<PagerSeverity, string> = { critical: 'Critical', error: 'Error', warning: 'Warning', info: 'Info' };

/**
 * A notify step's channel, and for a PagerDuty one its event, severity and dedup key. Those stay shown while the step has
 * any of them, whatever channel it names, so one left from another channel can be seen and taken out.
 */
function NotifyFields({ does, put, path, lead, after }: { does: ActionDoes; put: (change: Partial<StepParams>) => void } & Around) {
  const channels = useNotifyChannels();
  const choices: Choice[] = [['Kestrel', 'Kestrel'], ...(channels ?? []).filter(c => c.name.toLowerCase() !== 'kestrel').map(c => [c.name, c.name] as const)];
  const named = (does.channel ?? '').trim().toLowerCase();
  const pager = channels?.some(c => c.kind === PAGER_KIND && c.name.toLowerCase() === named) || pagerFieldsOf(does).length > 0;
  const resolve = does.event === 'resolve';
  return <div className="wf-fields">
    {lead}
    <Pick label="Channel" path={`${path}.channel`} value={does.channel ?? ''} choices={choices} set={channel => put({ channel })} />
    {after}
    {pager && <>
      <Pick label="PagerDuty event" path={`${path}.event`} value={does.event ?? 'trigger'} choices={[[ 'trigger', 'Trigger an alert' ], [ 'resolve', 'Resolve an alert' ]]}
        set={event => put(event === 'resolve' ? { event, severity: undefined } : { event: undefined })} />
      {(!resolve || does.severity !== undefined) && <Pick label="Severity" path={`${path}.severity`} value={does.severity ?? PAGER_DEFAULT_SEVERITY} choices={PAGER_SEVERITIES.map(s => [s, SEVERITY_LABEL[s]])}
        set={severity => put({ severity: severity === PAGER_DEFAULT_SEVERITY ? undefined : severity as PagerSeverity })} />}
      <Input label={resolve ? 'Dedup key of the alert to resolve (may use {{ref}})' : "Dedup key (this run and stage's own when empty; may use {{ref}})"} path={`${path}.dedupKey`} value={does.dedupKey ?? ''} set={dedupKey => put({ dedupKey })} />
    </>}
  </div>;
}

export function StepFields({ does, set, path = 'does', lead, after }: { does: ActionDoes; set: (does: ActionDoes) => void } & Around) {
  if (!isStepAction(does.action)) return null;
  const put = (change: Partial<StepParams>) => {
    const next = { ...does, ...change } as Record<string, unknown>;
    for (const key of Object.keys(next)) if (next[key] === undefined || next[key] === '') delete next[key];
    set(next as unknown as ActionDoes);
  };
  switch (does.action) {
    case 'notify':
      return <NotifyFields does={does} put={put} path={path} lead={lead} after={after} />;
    case 'propose-ticket-move':
      return <div className="wf-fields">
        <Pick label="Move to" path={`${path}.to`} value={does.to ?? ''} choices={TICKET_MOVES.map(to => [to, MOVE_LABEL[to]!])} set={to => put({ to: to as StepParams['to'] })} />
        <Input label="Ticket (the run's own when empty)" path={`${path}.ticket`} value={does.ticket ?? ''} set={ticket => put({ ticket })} />
      </div>;
    case 'ticket-comment':
      return <div className="wf-fields"><Input label="Ticket (the run's own when empty)" path={`${path}.ticket`} value={does.ticket ?? ''} set={ticket => put({ ticket })} /></div>;
    case 'create-ticket':
      return <div className="wf-fields">
        <Pick label="Tracker" path={`${path}.source`} value={does.source ?? ''} choices={CREATE_SOURCES.map(source => [source, SOURCE_LABEL[source]!])} set={source => put({ source: source as StepParams['source'] })} />
        <Input label="In (project, owner/repo or team key)" path={`${path}.in`} value={does.in ?? ''} set={value => put({ in: value })} />
        <Input label="Title" path={`${path}.title`} value={does.title ?? ''} set={title => put({ title })} />
      </div>;
    case 'request-label':
      return <div className="wf-fields"><Input label="Label" path={`${path}.label`} value={does.label ?? ''} set={label => put({ label })} /></div>;
    case 'wait': {
      const byTime = does.until !== undefined;
      return <div className="wf-fields">
        <Pick label="Wait" value={byTime ? 'until' : 'minutes'} choices={[[ 'minutes', 'For a time' ], [ 'until', 'Until a time' ]]}
          set={mode => put(mode === 'until' ? { minutes: undefined, until: '09:00', zone: Intl.DateTimeFormat().resolvedOptions().timeZone } : { until: undefined, zone: undefined, minutes: 60 })} />
        {byTime ? <>
          <Input label="Until (HH:MM or YYYY-MM-DDTHH:MM)" path={`${path}.until`} value={does.until ?? ''} set={until => put({ until })} />
          <Input label="Time zone" path={`${path}.zone`} value={does.zone ?? ''} set={zone => put({ zone })} />
        </> : <Input label="Minutes" path={`${path}.minutes`} value={String(does.minutes ?? '')} set={minutes => put({ minutes: minutes ? Number(minutes) : undefined })} />}
      </div>;
    }
    case 'store':
      return <div className="wf-fields">
        {lead}{after}
        <Input label="Collection" path={`${path}.collection`} value={does.collection ?? ''} set={collection => put({ collection })} />
        <Input label="Record id" path={`${path}.id`} value={does.id ?? ''} set={id => put({ id })} />
        <TextOf label="Write (one “field: text” a line)" path={`${path}.write`} multiline value={does.write} words={writeText} read={writeOf} set={write => put({ write })} />
        <TextOf label="Read (comma separated)" path={`${path}.read`} value={does.read} words={readText} read={readOf} set={read => put({ read })} />
      </div>;
    case 'followup':
      return <div className="wf-fields">
        {lead}{after}
        <Input label="Key (the same key is always the same followup)" path={`${path}.key`} value={does.key ?? ''} set={key => put({ key })} />
        <Input label="Title" path={`${path}.title`} value={does.title ?? ''} set={title => put({ title })} />
        <Input label="Collection (each record is an item: text, and optionally context and again)" path={`${path}.collection`} value={does.collection ?? ''} set={collection => put({ collection })} />
      </div>;
    default:
      return null;
  }
}
