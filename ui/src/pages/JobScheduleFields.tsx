import { CalendarDays } from 'lucide-react';
import { useEffect, useState } from 'react';
import { localMinute, scheduleProblem, scheduleWords, upcoming, type JobOccurrence, type JobSchedule } from '@kestrel/server/job-schedule';
import { useMinuteNow } from '../useNow.ts';
import { act, call } from '../store.ts';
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
type Preview = { schedule: JobSchedule; words: string; upcoming: JobOccurrence[] };

export function JobScheduleFields({ value, change, modeKey }: { value: JobSchedule; change: (schedule: JobSchedule) => void; modeKey: string }) {
  const now = useMinuteNow();
  const [text, setText] = useState(value.said ?? '');
  const [zone, setZone] = useState(value.zone);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [mode, setMode] = useState(() => localStorage.getItem(modeKey) === 'Set by hand' ? 'Set by hand' : 'Describe it');
  useEffect(() => { setText(value.said ?? ''); }, [value.said]);
  useEffect(() => { setZone(value.zone); }, [value.zone]);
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
  const showCurrent = !problem && (mode === 'Describe it'
    ? Boolean(text.trim()) && text === value.said && zone === value.zone
    : subdaily || (!editingTimes && !timeProblem));
  const manual = (patch: Partial<JobSchedule> = {}, updates: Record<string, string> = {}) => {
    setPreview(undefined);
    const { said: _said, ...base } = value;
    const rule = Object.entries({ ...parts, ...updates }).filter(([, field]) => field).map(([key, field]) => `${key}=${field}`).join(';');
    change({ ...base, ...patch, rule });
  };
  const convert = async () => {
    setBusy(true);
    setPreview(undefined);
    try {
      const result = await act(() => call<Preview>('/api/jobs/schedule-from-words', jsonBody('POST', { text, zone })));
      if (result) setPreview(result);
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
            setPreview(undefined);
            localStorage.setItem(modeKey, choice);
          }} />
          {choice}
        </label>)}
      </div>
      {mode === 'Describe it' ? <>
        <div className="schedule-description">
          <label>When should it run?<textarea className="form-control" rows={3} maxLength={1000} value={text} placeholder="Every other Tuesday at 2am"
            disabled={busy} onChange={e => { setText(e.target.value); setPreview(undefined); }} /></label>
          <button type="button" className="secondary-button" disabled={busy || !text.trim()} onClick={() => void convert()}>
            {busy ? 'Reading description…' : 'Preview schedule from text'}
          </button>
        </div>
        <ZonePicker label="Time zone" value={zone} change={next => { if (!busy) { setZone(next); setPreview(undefined); } }} />
      </> : <>
        {!hand && <p className="settings-help">This rule needs schedule fields that are unavailable in Set by hand.</p>}
        <fieldset className="job-schedule-manual" disabled={!hand || busy}>
          <div className="pairs">
            <label>Repeat every<input className="form-control" type="number" min="1" max="1000" value={parts.INTERVAL ?? 1}
              onChange={e => manual({}, { INTERVAL: e.target.value || '0' })} /></label>
            <label>Interval unit<select className="form-control" aria-label="Interval unit" value={parts.FREQ} onChange={e => manual({}, {
              FREQ: e.target.value, BYHOUR: '', BYMINUTE: '',
            })}>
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
          {!subdaily && <label>Times of day<input className="form-control" key={times} defaultValue={times} placeholder="06:00, 18:00" onChange={() => setEditingTimes(true)} onBlur={e => {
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
    {(preview || showCurrent) && <aside className="job-schedule-summary" aria-label="Schedule preview">
      {preview ? <>
        {readBack(preview.words, preview.upcoming, preview.schedule.zone)}
        <div><button type="button" className="secondary-button" onClick={() => {
          change(preview.schedule);
          setPreview(undefined);
        }}>Use this schedule</button></div>
      </> : readBack(scheduleWords(value), upcoming(value, now, 3), value.zone)}
    </aside>}
  </div>;
}

const zones = [...new Set(['UTC', ...Intl.supportedValuesOf('timeZone')])].map(value => ({ value, label: value }));
function ZonePicker({ label, value, change }: { label: string; value: string; change: (zone: string) => void }) {
  return <div className="job-zone">
    <span>{label}</span>
    <ProjectChoicePicker choices={zones} value={value} onSelect={change} label={label} noun="time zone" dialogLabel="Choose a time zone" />
  </div>;
}
