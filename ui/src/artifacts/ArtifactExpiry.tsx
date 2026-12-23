// When artifacts move to Removed by themselves (docs/designs/kestrel-artifacts.md, Additions after approval, 2026-12-22;
// the "expire" drawing in design/artifacts/): one dialog for a row's … menu, the document view and the selection bar
// with several at once. A date and a time in this computer's zone, kept as one absolute time; Clear date removes it.
// Nothing expires unless chosen. The server refuses a time that has passed, with the reason, which is said here.
import { useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { CalendarClock } from 'lucide-react';
import { DialogShell } from '../components/DialogShell.tsx';
import { setExpiry } from './library.ts';

export interface ExpiryTarget {
  id: string;
  name: string;
  expires: number | null;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dateText = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const timeText = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}`;

/** The time a date and a time of day name in this computer's zone, or null when they do not make one. */
export function localTime(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const at = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  return at.getFullYear() === Number(d[1]) && at.getMonth() === Number(d[2]) - 1 && at.getDate() === Number(d[3]) ? at.getTime() : null;
}

export function ExpiryDialog({ targets, onClose, now = Date.now() }: { targets: readonly ExpiryTarget[]; onClose: () => void; now?: number }) {
  // One chosen time shared by every target starts the fields; else tomorrow, at the end of the day.
  const shared = targets.length && targets.every((t) => t.expires === targets[0]!.expires) ? targets[0]!.expires : null;
  const start = new Date(shared ?? now + 24 * 3_600_000);
  const [date, setDate] = useState(dateText(start));
  const [time, setTime] = useState(shared ? timeText(start) : '23:59');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const any = targets.some((t) => t.expires !== null);
  const at = localTime(date, time);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const save = async (value: number | null) => {
    if (value !== null && value <= Date.now()) return setProblem('That time has already passed. Choose a time in the future.');
    setBusy(true);
    setProblem('');
    const refused = await setExpiry(targets, value);
    setBusy(false);
    if (refused) setProblem(refused);
    else onClose();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (at !== null) void save(at);
  };
  const eyebrow = targets.length === 1 ? targets[0]!.name.split('/').pop()! : `${targets.length} artifacts`;
  return (
    <DialogShell className="art-expiry-dialog" icon={<CalendarClock size={20} aria-hidden />} eyebrow={eyebrow} title="Expiration date" busy={busy} dismissOnBackdrop onClose={onClose}
      actions={<>
        {any && <button type="button" className="link-button art-expiry-clear" disabled={busy} onClick={() => void save(null)}>Clear date</button>}
        <button type="submit" form="art-expiry-form" className="pr-merge-confirm" disabled={busy || at === null}>Save</button>
      </>}>
      <form id="art-expiry-form" className="art-expiry-form" onSubmit={submit}>
        <div className="art-expiry-fields">
          <input autoFocus required aria-label="Expiration date" className="form-control" type="date" min={dateText(new Date(now))} value={date} onChange={(e) => setDate(e.target.value)} />
          <input required aria-label="Expiration time" className="form-control" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
        <p className="art-expiry-help">
          At this time ({zone}), {targets.length === 1 ? 'the file and all its versions move' : 'these files and all their versions move'} to Removed. You can restore them for 30 days.
        </p>
        {problem && <p className="field-error" role="alert">{problem}</p>}
      </form>
    </DialogShell>
  );
}

/** Opens the dialog over the page for these artifacts. */
export function openExpiry(targets: readonly ExpiryTarget[], after?: () => void): void {
  if (!targets.length) return;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const close = () => {
    root.unmount();
    host.remove();
    after?.();
  };
  root.render(<ExpiryDialog targets={targets} onClose={close} />);
}
