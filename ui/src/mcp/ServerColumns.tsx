// The two halves of a server's page and of Add a server (drawn in design/server-availability): who gets it, and what it
// is. Side by side when the settings pane has the room for both, one under the other when not.
import type { ReactNode } from 'react';
import { PageSection } from '../components/PageSection.tsx';

export function ServerColumns({ access, connection }: { access: ReactNode; connection: ReactNode }) {
  return (
    <div className="mcp-columns">
      <PageSection title="Session access" className="settings-section">{access}</PageSection>
      <PageSection title="Connection" className="settings-section">{connection}</PageSection>
    </div>
  );
}
