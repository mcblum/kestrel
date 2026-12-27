// A record's fields being edited, as a tree or as JSON: two views of one draft. The view chosen is remembered; nothing
// typed is, and neither are the draft's folds, which name its keys.
import { Suspense, useRef } from 'react';
import type { StoreFields, StoreSource } from '@kestrel/factories';
import { CodeField } from '../../components/CodeField.tsx';
import { CopyButton } from '../../components/CopyButton.tsx';
import { PageHeaderTab } from '../../pages/PageHeader.tsx';
import { useRemembered } from '../remembered.ts';
import { JsonTree } from './RecordJson.tsx';
import type { OpenEdit } from './treeEditing.ts';
import './json-tree.css';

export const DRAFT_VIEWS = ['JSON', 'Tree'];

/** What is in the editor: the JSON as it is written, and what it reads as. */
export interface DraftText { text: string; read: StoreSource }

export function RecordDraft({ draft, setText, setFields, open, setOpen, remembered, statusId }: {
  draft: DraftText;
  setText: (text: string) => void;
  setFields: (fields: StoreFields) => void;
  open: OpenEdit | null;
  setOpen: (open: OpenEdit | null) => void;
  /** Where the view chosen is remembered. */
  remembered: string;
  statusId: string;
}) {
  const [view, setView] = useRemembered(remembered, 'JSON', (saved) => DRAFT_VIEWS.includes(saved));
  const field = useRef<HTMLTextAreaElement>(null);
  const { text, read } = draft;
  const wrong = 'problem' in read ? read : null;
  // Text the tree cannot draw is shown as text, whichever view was asked for.
  const shown = wrong ? 'JSON' : view;
  const goToError = () => {
    const at = field.current;
    if (!wrong || !at) return;
    at.focus();
    at.setSelectionRange(wrong.at, wrong.at + 1);
    // No browser says where a character of a text field is drawn: a copy holding only what is before it is as high as it is far down.
    const before = at.cloneNode() as HTMLTextAreaElement;
    before.value = text.slice(0, wrong.at);
    before.setAttribute('aria-hidden', 'true');
    before.style.cssText = 'position: absolute; visibility: hidden; height: 0; min-height: 0';
    at.after(before);
    const down = before.scrollHeight;
    before.remove();
    at.scrollTop = down - at.clientHeight / 2;
  };
  return <div className="record-document">
    <div className="local-tabs" role="group" aria-label="Record view">
      {DRAFT_VIEWS.map((name) => <PageHeaderTab key={name} label={name} selected={shown === name} aria-pressed={shown === name}
        disabled={shown !== name && (open !== null || wrong !== null)} onClick={() => setView(name)} />)}
    </div>
    {'fields' in read && shown === 'Tree' ? <Suspense fallback={<p role="status" className="note">Loading record…</p>}>
      <JsonTree value={read.fields} store="draft" record="draft" place="page" edit={{ change: (value) => setFields(value as StoreFields), open, setOpen }} />
    </Suspense> : <div className="record-source">
      <div className="json-tree-actions">
        {wrong && <button type="button" className="link-button" onClick={goToError}>Go to error</button>}
        <CopyButton value={text} label="JSON" />
      </div>
      <CodeField fieldRef={field} language="json" aria-label="Record JSON" aria-describedby={statusId} aria-invalid={wrong !== null} spellCheck={false} autoCapitalize="off" autoCorrect="off"
        value={text} onChange={(event) => setText(event.target.value)} />
    </div>}
  </div>;
}
