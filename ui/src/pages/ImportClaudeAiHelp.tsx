// What to do before picking a claude.ai export (import design, section 8): claude.ai offers chats and
// Projects only as the account's data export, which the person downloads themselves; Kestrel reads two
// of its zips and never asks claude.ai for anything. Shown by the Import page's "Import Claude chats and Projects…".
import { platform } from '../platform.ts';

export function ImportClaudeAiHelp({ canPick, disabled, onChoose, onClose }: { canPick: boolean; disabled: boolean; onChoose: () => void; onClose: () => void }) {
  // Only macOS's panel takes files and folders in one.
  const folderToo = platform() === 'mac';
  return (
    <section className="import-export-help" aria-label="Import Claude chats and Projects…">
      <h2>Import a Claude account export</h2>
      <ol>
        <li>In claude.ai, open <strong>Settings → Privacy</strong> and choose <strong>Export data</strong>. Claude emails you a link when the export is ready.</li>
        <li>Open the link in the browser you are signed in to claude.ai with, and download the files whose names start with <strong>conversations</strong> and <strong>projects</strong>. Leave them as zips.</li>
        <li>Choose those zips here{folderToo ? ', or the folder they are in' : ''}. The chats and Projects in them are listed below, to pick from like the rest.</li>
      </ol>
      <p>Kestrel reads the files where they are and changes nothing in them. A chat arrives with no project, because the export does not say which Project it was in.</p>
      {!canPick && <p role="status">Choosing the export needs Kestrel’s app, which can read the files; a browser cannot.</p>}
      <div className="import-export-help-actions">
        <button type="button" className="primary-button small" disabled={disabled || !canPick} onClick={onChoose}>Choose the export…</button>
        <button type="button" className="secondary-button small" onClick={onClose}>Close</button>
      </div>
    </section>
  );
}
