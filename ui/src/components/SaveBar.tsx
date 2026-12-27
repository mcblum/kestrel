// The Save bar of a settings screen: one for the whole screen, pinned to its bottom edge, saving
// or discarding every draft on it (unsaved.ts). Disabled until something changes (Matt,
// 2026-11-20). A screen whose settings save as they are changed has no drafts, and so no bar. Also
// the warning shown when the user leaves a screen with changes not saved.
import { WorkspaceSideContext } from '../workspaceSide.ts';
import { useContext, useLayoutEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { inScope, discardDrafts, leave, saveDrafts, shownDrafts, useDrafts } from '../unsaved.ts';
import { DialogShell } from './DialogShell.tsx';
import '../styles/save-bar.css';

/** What the bar of one record's or item's own editor says instead: it is left by Cancel, and its problem is a quiet status, changing as it is typed. */
export interface OwnSaveBar {
  label: string;
  submit: string;
  cancel: () => void;
  /** Said while there is nothing to save. */
  idle: string;
  /** The problem is only an edit still open, not a mistake. */
  open: boolean;
  /** The status's id, for the field it describes. */
  statusId: string;
}

/** `watch`: what decides which editors are shown (a page's section), so the bar looks again when it changes. */
export function SaveBar({ watch, sticky = false, status, own }: { watch?: string; sticky?: boolean; status?: string; own?: OwnSaveBar }) {
  const side = useContext(WorkspaceSideContext);
  const { drafts } = useDrafts();
  const [saving, setSaving] = useState(false);
  // Editors in a section that is not shown stay on the page; only the ones in view count.
  const [shown, setShown] = useState(0);
  useLayoutEffect(() => setShown(shownDrafts(drafts, side).length), [drafts, watch, side]);
  if (shown === 0) return null;
  const visible = shownDrafts(drafts, side);
  const changed = visible.some((d) => d.changed);
  const blocked = visible.some((d) => d.changed && d.blocked);
  const problem = visible.find((d) => d.changed && d.problem !== null)?.problem ?? null;
  return (
    <footer className={`save-bar${sticky ? ' sticky' : ''}`} aria-label={own?.label ?? 'Save changes'}>
      <span id={own?.statusId} className={`save-bar-status${problem && !own?.open ? ' problem' : ''}`} role={problem && !own ? 'alert' : 'status'}>{problem ?? (changed ? (status ?? 'You have changes that are not saved.') : own?.idle ?? 'No changes to save.')}</span>
      {own ? <button type="button" className="secondary-button" disabled={saving} onClick={own.cancel}>Cancel</button>
        : <button type="button" className="secondary-button" disabled={!changed || saving} onClick={() => discardDrafts(visible)}>Discard</button>}
      <button type="button" className="primary-button" disabled={!changed || blocked || problem !== null || saving} onClick={async () => {
        setSaving(true);
        try { await saveDrafts(side, false, visible); } finally { setSaving(false); }
      }}>{saving ? 'Saving…' : own?.submit ?? 'Save changes'}</button>
    </footer>
  );
}

/** Asked once, at the app's root, whenever the user leaves a screen with a changed draft. */
export function UnsavedDialog() {
  const { drafts, leaving, scope } = useDrafts();
  const [busy, setBusy] = useState(false);
  if (!leaving) return null;
  const changed = drafts.filter(d => d.changed && !d.persistent && inScope(d, scope));
  const what = [...new Set(changed.map((d) => d.what))].join(' and ');
  const problem = changed.find((d) => d.problem !== null)?.problem ?? null;
  const blocked = changed.some((d) => d.blocked);
  return (
    <DialogShell icon={<Save size={18} />} eyebrow="Unsaved changes" title={`Save your changes to ${what}?`} busy={busy} onClose={leave.stay}
      actions={
        <>
          <button type="button" className="pr-merge-cancel" disabled={busy} onClick={leave.discard}>Discard</button>
          <button type="button" className="pr-merge-confirm" data-autofocus disabled={busy || blocked || problem !== null} onClick={async () => {
            setBusy(true);
            try { await leave.save(); } finally { setBusy(false); }
          }}>{busy ? 'Saving…' : 'Save'}</button>
        </>
      }>
      <p>You changed {what} and have not saved. If you leave now without saving, those changes are lost.</p>
      {problem && <p role="alert">They cannot be saved as they are: {problem}</p>}
    </DialogShell>
  );
}
