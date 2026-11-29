import { Import } from 'lucide-react';
import { opener, openView } from '../route.ts';

export function ImportOnboarding() {
  return (
    <section className="onboard-card" aria-label="Import from Claude, Codex, and OpenCode">
      <Import className="onboard-icon" aria-hidden />
      <div className="onboard-text">
        <h2>Import from Claude, Codex, and OpenCode</h2>
        <p>Bring in sessions from Claude Code, Claude Desktop, Codex, and OpenCode, plus chats from a claude.ai export, and carry them on here.</p>
      </div>
      <div className="onboard-actions">
        <button type="button" className="primary-button" {...opener((newTab) => openView({ kind: 'import' }, newTab))}>
          Import sessions
        </button>
      </div>
    </section>
  );
}
