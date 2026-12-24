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

/** `watch`: what decides which editors are shown (a page's section), so the bar looks again when it changes. */
export function SaveBar({ watch, sticky = false, status }: { watch?: string; sticky?: boolean; status?: string }) {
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
  const wrong = problem ?? (saving ? null : visible.find((d) => d.changed && d.failure)?.failure ?? null);
  const action = visible.find((d) => d.changed && d.action)?.action;
  return (
    <footer className={`save-bar${sticky ? ' sticky' : ''}`} aria-label="Save changes">
      <span className={`save-bar-status${wrong ? ' problem' : ''}`} role={wrong ? 'alert' : 'status'}>{wrong ?? (changed ? (status ?? 'You have changes that are not saved.') : 'No changes to save.')}</span>
      <button type="button" className="secondary-button" disabled={!changed || saving} onClick={() => discardDrafts(visible)}>Discard</button>
      <button type="button" className="primary-button" disabled={!changed || blocked || problem !== null || saving} onClick={async () => {
        setSaving(true);
        try { await saveDrafts(side, false, visible); } finally { setSaving(false); }
      }}>{saving ? (action?.busy ?? 'Saving…') : (action?.label ?? 'Save changes')}</button>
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
  const action = changed.find((d) => d.action)?.action;
  return (
    <DialogShell icon={<Save size={18} />} eyebrow="Unsaved changes" title={`Save your changes to ${what}?`} busy={busy} onClose={leave.stay}
      actions={
        <>
          <button type="button" className="pr-merge-cancel" disabled={busy} onClick={leave.discard}>Discard</button>
          <button type="button" className="pr-merge-confirm" data-autofocus disabled={busy || blocked || problem !== null} onClick={async () => {
            setBusy(true);
            try { await leave.save(); } finally { setBusy(false); }
          }}>{busy ? (action?.busy ?? 'Saving…') : (action?.label ?? 'Save')}</button>
        </>
      }>
      <p>You changed {what} and have not saved. If you leave now without saving, those changes are lost.</p>
      {problem && <p role="alert">They cannot be saved as they are: {problem}</p>}
    </DialogShell>
  );
}
