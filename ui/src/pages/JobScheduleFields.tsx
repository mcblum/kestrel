import { CalendarDays } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { localMinute, scheduleProblem, scheduleWords, upcoming, type JobOccurrence, type JobSchedule } from '@kestrel/server/job-schedule';
import { useMinuteNow } from '../useNow.ts';
import { act, call, drafts } from '../store.ts';
import { ProjectChoicePicker } from '../components/ProjectPicker.tsx';
import { jsonBody } from './jobActions.ts';

export function formatJobTime(at: number, zone: string) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: zone, weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(at);
}

const DEFAULT_SAID = 'Every day at 9am';

export function initialJobSchedule(): JobSchedule {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day = new Date(localMinute(Date.now(), zone)).toISOString().slice(0, 10);
  // A new job's schedule is shown as it will be saved: the description, the by-hand fields and Next runs all say it.
  return { rule: 'FREQ=DAILY', zone, from: `${day}T09:00`, said: DEFAULT_SAID };
}

const units = { MINUTELY: 'Minutes', HOURLY: 'Hours', DAILY: 'Days', WEEKLY: 'Weeks' };
const weekdays = { MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' };
const pad = (value: string) => value.padStart(2, '0');

interface JobScheduleFieldsProps {
  value: JobSchedule;
  change: (schedule: JobSchedule) => void;
  /** What typed here is not in `value` yet, as the Save bar says it: a description not read, or times of day not taken. Null when nothing. */
  pending: (unread: string | null) => void;
  modeKey: string;
  /** Factory sections can be left with a description still waiting to be read. */
  descriptionBase?: string;
}

export function JobScheduleFields({ value, change, pending, modeKey, descriptionBase }: JobScheduleFieldsProps) {
  const now = useMinuteNow();
  const [restored] = useState(() => {
    if (!descriptionBase) return;
    try {
      const draft = JSON.parse(drafts.get(modeKey));
      if (draft.base === descriptionBase) return draft as { text: string; zone: string };
    } catch { return; }
  });
  const [text, setText] = useState(restored?.text ?? value.said ?? '');
  const [zone, setZone] = useState(restored?.zone ?? value.zone);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState(() => {
    // Stored factory schedules can predate descriptions. Show their actual times immediately.
    const choice = localStorage.getItem(modeKey);
    if (choice === 'Set by hand' || choice === 'Describe it') return choice;
    return descriptionBase && !value.said && !restored ? 'Set by hand' : 'Describe it';
  });
  // The inputs follow the draft only while they agree with it: something typed and not read yet is kept when a field
  // set by hand changes the draft under it.
  const drawn = useRef({ said: value.said, zone: value.zone });
  useEffect(() => {
    const before = drawn.current;
    if (before.said === value.said && before.zone === value.zone) return;
    drawn.current = { said: value.said, zone: value.zone };
    if (value.said !== undefined) setText(value.said);
    else setText(current => current === before.said ? '' : current);
    setZone(current => value.said !== undefined || current === before.zone ? value.zone : current);
  }, [value.said, value.zone]);
  const problem = scheduleProblem(value);
  const parts = Object.fromEntries(value.rule.split(';').map(part => part.split('='))) as Record<string, string>;
  const subdaily = parts.FREQ === 'MINUTELY' || parts.FREQ === 'HOURLY';
  const hand = Object.hasOwn(units, parts.FREQ ?? '') && !parts.BYMONTHDAY && (!subdaily || (!parts.BYHOUR && !parts.BYMINUTE));
  const [date = '', time = '09:00'] = value.from.split('T');
  const [hour = '09', minute = '00'] = time.split(':');
  const days = parts.BYDAY?.split(',') ?? [];
  const hours = parts.BYHOUR?.split(',') ?? [hour];
  const minutes = parts.BYMINUTE?.split(',') ?? [minute];
  const period = parts.FREQ === 'MINUTELY' ? 'Any minute' : parts.FREQ === 'HOURLY' ? minutes.map(m => pad(m)).join(', ') : '';
  const times = hours.flatMap(h => minutes.map(m => `${pad(h)}:${pad(m)}`)).join(', ');
  const [timeProblem, setTimeProblem] = useState('');
  const [editingTimes, setEditingTimes] = useState(false);
  /** Raised to draw the times-of-day field afresh, with the draft's times in it. */
  const [timesDrawn, setTimesDrawn] = useState(0);
  const showCurrent = !problem && (mode === 'Describe it'
    ? Boolean(text.trim()) && text === value.said && zone === value.zone
    : subdaily || (!editingTimes && !timeProblem));
  // The description and its zone are kept under either mode, so they stay pending until read or discarded.
  const undescribed = busy || text !== (value.said ?? '') || zone !== value.zone;
  useEffect(() => {
    if (descriptionBase) drafts.set(modeKey, undescribed ? JSON.stringify({ base: descriptionBase, text, zone }) : '');
  }, [descriptionBase, modeKey, undescribed, text, zone]);
  // The times-of-day field counts only while it is on the page.
  const timesOpen = mode === 'Set by hand' && !subdaily && (editingTimes || Boolean(timeProblem));
  const unread = timesOpen ? timeProblem || 'Finish the times of day before saving.'
    : undescribed ? 'Set the schedule from what you typed under Describe it before saving.' : null;
  useEffect(() => { pending(unread); }, [unread]);
  /** Takes back a description and zone typed and not set, and keeps the rest of the draft. */
  const revert = <button type="button" className="secondary-button" disabled={busy} onClick={() => {
    setText(value.said ?? '');
    setZone(value.zone);
  }}>Discard description changes</button>;
  const manual = (patch: Partial<JobSchedule> = {}, updates: Record<string, string> = {}) => {
    const { said: _said, ...base } = value;
    const rule = Object.entries({ ...parts, ...updates }).filter(([, field]) => field).map(([key, field]) => `${key}=${field}`).join(';');
    change({ ...base, ...patch, rule });
  };
  // Closing or discarding the editor while a description is being read must not recreate its draft.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const convert = async () => {
    setBusy(true);
    try {
      // What was read is the job's schedule from here on: the Save bar saves it, and leaving asks first.
      const result = await act(() => call<{ schedule: JobSchedule }>('/api/jobs/schedule-from-words', jsonBody('POST', { text, zone })));
      if (!mounted.current) return;
      if (result) change(result.schedule);
    } finally {
      setBusy(false);
    }
  };
  const readBack = (words: string, runs: JobOccurrence[], timeZone: string) => {
    const dateFormat = new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'short', month: 'short', day: 'numeric' });
    const timeFormat = new Intl.DateTimeFormat(undefined, { timeZone, hour: 'numeric', minute: '2-digit' });
    return <div className="schedule-readback">
      <h2><CalendarDays size={16} aria-hidden />Next runs</h2>
      <strong>{words}</strong>
      <ul>{runs.map(run => <li key={run.id}>
        <span>{dateFormat.format(run.at)}</span>
        <time dateTime={new Date(run.at).toISOString()}>{timeFormat.format(run.at)}</time>
      </li>)}</ul>
      <small>{timeZone}</small>
    </div>;
  };
  return <div className="job-schedule-layout">
    <div className="job-schedule-inputs">
      <div className="settings-choices inline" role="radiogroup" aria-label="Schedule mode">
        {['Describe it', 'Set by hand'].map(choice => <label key={choice} className="settings-choice">
          <input type="radio" name={modeKey} value={choice} checked={mode === choice} disabled={busy} onChange={() => {
            setMode(choice);
            setEditingTimes(false);
            setTimeProblem('');
            localStorage.setItem(modeKey, choice);
          }} />
          {choice}
        </label>)}
      </div>
      {mode === 'Describe it' ? <>
        <div className="schedule-description">
          <label>When should it run?<textarea className="form-control" rows={3} maxLength={1000} value={text} placeholder="Every other Tuesday at 2am"
            disabled={busy} onChange={e => setText(e.target.value)} /></label>
          <button type="button" className="secondary-button" disabled={busy || !text.trim()} onClick={() => void convert()}>
            {busy ? 'Reading description…' : 'Set schedule from text'}
          </button>
          {undescribed && !busy && revert}
        </div>
        <ZonePicker label="Time zone" value={zone} change={next => { if (!busy) setZone(next); }} />
      </> : <>
        {undescribed && !busy && <div className="schedule-description" role="status">
          <p className="settings-help">A description or time zone changed under Describe it has not been set, so you cannot save yet. Set it there, or discard it to keep the schedule below.</p>
          {revert}
        </div>}
        {!hand && <p className="settings-help">This rule needs schedule fields that are unavailable in Set by hand.</p>}
        <fieldset className="job-schedule-manual" disabled={!hand || busy}>
          <div className="pairs">
            <label>Repeat every<input className="form-control" type="number" min="1" max="1000" value={parts.INTERVAL ?? 1}
              onChange={e => manual({}, { INTERVAL: e.target.value || '0' })} /></label>
            <label>Interval unit<select className="form-control" aria-label="Interval unit" value={parts.FREQ} onChange={e => {
              // The times-of-day field is drawn afresh for the new unit, so what was wrong with the old entry goes with it.
              setEditingTimes(false);
              setTimeProblem('');
              setTimesDrawn(count => count + 1);
              manual({}, { FREQ: e.target.value, BYHOUR: '', BYMINUTE: '' });
            }}>
              {!hand && <option value={parts.FREQ}>Custom rule</option>}
              {Object.entries(units).map(([key, title]) => <option value={key} key={key}>{title}</option>)}
            </select></label>
          </div>
          <fieldset className="job-weekdays">
            <legend>Weekdays</legend>
            {Object.entries(weekdays).map(([key, title]) => <label className="tick" key={key}>
              <input type="checkbox" checked={days.includes(key)} onChange={e => manual({}, {
                BYDAY: Object.keys(weekdays).filter(day => day === key ? e.target.checked : days.includes(day)).join(','),
              })} />{title}
            </label>)}
          </fieldset>
          {!subdaily && <label>Times of day<input className="form-control" key={`${timesDrawn}|${times}`} defaultValue={times} placeholder="06:00, 18:00" onChange={() => setEditingTimes(true)} onBlur={e => {
            setEditingTimes(false);
            const entries = [...new Set(e.target.value.trim().split(/\s*,\s*/))];
            if (entries.some(entry => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(entry))) {
              setTimeProblem('Enter comma-separated times in HH:MM format.');
              return;
            }
            const hh = [...new Set(entries.map(entry => Number(entry.slice(0, 2))))];
            const mm = [...new Set(entries.map(entry => Number(entry.slice(3))))];
            if (entries.length !== hh.length * mm.length) {
              setTimeProblem('Use the same minutes in each selected hour.');
              return;
            }
            setTimeProblem('');
            if (entries.join(', ') !== times) manual({}, { BYHOUR: hh.join(','), BYMINUTE: mm.join(',') });
          }} /></label>}
          {subdaily && <small>{period}{parts.FREQ === 'HOURLY' ? ' minutes past the hour' : ''}</small>}
          {!subdaily && timeProblem && <p role="status">{timeProblem}</p>}
          <div className="pairs">
            <label>Start date<input className="form-control" type="date" value={date} onChange={e => manual({ from: `${e.target.value}T${time}` })} /></label>
            <label>Start time<input className="form-control" type="time" value={time} onChange={e => manual({ from: `${date}T${e.target.value}` })} /></label>
          </div>
          <ZonePicker label="Time zone" value={value.zone} change={next => manual({ zone: next })} />
        </fieldset>
        {problem && <p role="status">{problem}</p>}
      </>}
    </div>
    <aside className="job-schedule-summary" aria-label="Schedule" aria-live="polite">
      {showCurrent ? readBack(scheduleWords(value), upcoming(value, now, 3), value.zone)
        : <p className="settings-help">{busy ? 'Reading the description…'
          : mode === 'Describe it' ? (text.trim() ? 'Choose Set schedule from text to see the next runs. The schedule is not changed until then.' : 'Describe when it should run.')
          : 'Finish the fields to see the next runs.'}</p>}
    </aside>
  </div>;
}

const zones = [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])].map(value => ({ value, label: value }));
function ZonePicker({ label, value, change }: { label: string; value: string; change: (zone: string) => void }) {
  return <div className="job-zone">
    <span>{label}</span>
    <ProjectChoicePicker choices={zones} value={value} onSelect={change} label={label} noun="time zone" dialogLabel="Choose a time zone" />
  </div>;
}
