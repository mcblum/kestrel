// The outcome marks of a workflow's runs and of each visit in a run's history (design/run-trace): one mark per
// outcome, coloured only where the colour means something (green done, amber waiting on you, red failed).
// A run that succeeded though a stage failed on the way is a grey warning sign: amber is only ever waiting on you.
import { CircleCheck, CircleMinus, CirclePause, CircleStop, CircleX, Clock3, TriangleAlert, type LucideIcon } from 'lucide-react';
import { needsYou, type RunStatus } from './floorModel.ts';
import type { MarkTone } from './runTrace.ts';

const TONE_ICON: Record<Exclude<MarkTone, 'live'>, LucideIcon> = { done: CircleCheck, warned: TriangleAlert, failed: CircleX, waiting: Clock3, quiet: CircleMinus };

export function ToneMark({ tone, label, size = 17 }: { tone: MarkTone; label: string; size?: number }) {
  if (tone === 'live') return <span className="run-mark live" style={{ width: size, height: size }} role="img" aria-label={label}><span className="working-pulse" /></span>;
  const Icon = TONE_ICON[tone];
  return <Icon className={`run-mark ${tone}`} size={size} role="img" aria-label={label} />;
}

/** A run's status as its mark. */
export function RunMark({ status, failed, warned }: { status: RunStatus; failed?: boolean; warned?: string | null }) {
  if (status === 'Paused') return <CirclePause className="run-mark quiet" size={17} role="img" aria-label="Paused" />;
  if (status === 'Stopped') return failed ? <ToneMark tone="failed" label="Stopped" /> : <CircleStop className="run-mark quiet" size={17} role="img" aria-label="Stopped" />;
  if (status === 'Failed') return <ToneMark tone="failed" label="Failed" />;
  if (status === 'Finished' && warned) return <ToneMark tone="warned" label={`Finished, ${warned}`} />;
  if (status === 'Finished') return <ToneMark tone="done" label="Finished" />;
  if (status === 'Stopping') return <ToneMark tone="live" label="Stopping" />;
  if (status === 'Running') return <ToneMark tone="live" label="Running" />;
  return <ToneMark tone={needsYou(status) ? 'waiting' : 'live'} label={status} />;
}
