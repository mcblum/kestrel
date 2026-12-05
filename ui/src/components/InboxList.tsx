import { ProjectChoicePicker } from './ProjectPicker.tsx';
import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Ellipsis, Github, Gitlab, Play, Search, Ticket } from 'lucide-react';
import { actionClick } from '../route.ts';

export function InboxSearch({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="session-search inbox-search">
      <Search aria-hidden />
      <input aria-label={label} placeholder={label} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

export function InboxReference({ service, children }: { service: string; children: ReactNode }) {
  const Icon = service === 'GitHub' ? Github : service === 'GitLab' ? Gitlab : Ticket;
  return (
    <span className="inbox-reference" title={service}>
      <Icon aria-hidden />
      <span className="visually-hidden">{service} </span>
      {children}
    </span>
  );
}

export function InboxRowMenu({ label, onClick }: { label: string; onClick: (event: MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button type="button" className="icon-button inbox-row-menu" aria-haspopup="menu" aria-label={label} title={label} onClick={onClick}>
      <Ellipsis aria-hidden />
    </button>
  );
}

export function InboxStartButton({ label, reference, onStart }: { label: string; reference: string; onStart: (newTab: boolean) => void | Promise<void> }) {
  const starting = useRef(false);
  const [pending, setPending] = useState(false);
  const name = pending ? `Starting ${reference}…` : `${label} for ${reference}`;
  return (
    <button
      type="button"
      className="secondary-button small inbox-start"
      aria-label={name}
      title={name}
      disabled={pending}
      {...actionClick(async (newTab) => {
        if (starting.current) return;
        starting.current = true;
        setPending(true);
        try {
          await onStart(newTab);
        } finally {
          starting.current = false;
          setPending(false);
        }
      })}
    >
      <Play aria-hidden />
      <span>{pending ? 'Starting…' : label}</span>
    </button>
  );
}

/** One select of the filter row; its first choice is no filter. */
export function InboxPick({ label, any, value, choices, onChange }: { label: string; any: string; value: string; choices: readonly (string | { value: string; label: string })[]; onChange: (value: string) => void }) {
  const options = choices.map((choice) => typeof choice === 'string' ? { value: choice, label: choice } : choice);
  return (
    <select aria-label={label} className={`form-control inbox-pick${value ? ' set' : ''}`} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{any}</option>
      {value && !options.some((option) => option.value === value) && <option value={value}>{value}</option>}
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  );
}

export function InboxProjectFilter({ value, choices, onChange, missingLabel = value }: {
  value: string;
  choices: readonly { value: string; label: string }[];
  onChange: (project: string) => void;
  missingLabel?: string;
}) {
  const missing = value && !choices.some(choice => choice.value === value);
  return <ProjectChoicePicker value={value} onSelect={onChange} choices={[
    { value: '', label: 'Any project' },
    ...(missing ? [{ value, label: missingLabel }] : []),
    ...choices,
  ]} />;
}
