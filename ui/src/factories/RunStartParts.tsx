// The parts of Start a workflow as Design drew them (design/workflow-start): the folded Initial prompt row, and the strip
// naming the first stage with Start run at its right end.
import type { ReactNode } from 'react';
import { ArrowRight, ChevronRight, Play } from 'lucide-react';
import { StageKindIcon } from './FlowAtoms.tsx';
import { useRemembered } from './remembered.ts';
import type { FirstStage } from './firstStage.ts';

const OPEN = 'yes';

/**
 * "Initial prompt  Optional", folded until opened. Whether it is open is the user's choice, kept per account and form;
 * until they choose, a form that already holds text opens with it. Folded with text, the row shows the text's start.
 */
export function InitialPrompt({ formKey, text, setText }: { formKey: string; text: string; setText: (next: string) => void }) {
  const [open, setOpen] = useRemembered(`${formKey}.prompt-open`, text.trim() ? OPEN : '');
  const isOpen = open === OPEN;
  return <details className="run-start-prompt" open={isOpen}>
    <summary onClick={(event) => { event.preventDefault(); setOpen(isOpen ? 'no' : OPEN); }}>
      <ChevronRight aria-hidden />
      <strong>Initial prompt</strong>
      <span className="muted">{(!isOpen && text.trim()) || 'Optional'}</span>
    </summary>
    {isOpen && <textarea aria-label="Initial prompt" rows={3} value={text} onChange={(event) => setText(event.target.value)} />}
  </details>;
}

/** The first stage and Start run. `missing` says what is still to be chosen instead of the stage. */
export function FirstStageStrip({ stage, missing, disabled, onStart }: { stage: FirstStage | null; missing: string | null; disabled: boolean; onStart: () => void }) {
  let body: ReactNode = null;
  if (missing) body = <><ArrowRight aria-hidden /><div><span className="muted">{missing}</span></div></>;
  else if (stage) body = <><StageKindIcon icon={stage.icon} size={18} /><div><span className="muted">First stage</span> <strong>{stage.name}</strong><small>{stage.line}</small></div></>;
  return <div className="run-start-first">
    <div className="run-start-stage">{body}</div>
    <button type="button" className="primary-button" disabled={disabled} onClick={onStart}><Play aria-hidden />Start run</button>
  </div>;
}
