// An artifact opened from a library, in a tab of the top strip (docs/designs/kestrel-artifacts.md, section 10): the same
// document view a session's strip shows, with Back going to the Artifacts page. A factory's artifact while Factories is
// off is not reachable and says so (the server answers that it is not here).
import { ArtifactDocumentView } from '../components/ArtifactDocumentView.tsx';
import '../styles/artifacts.css';
import { useArtifactLibrary } from './library.ts';

export function ArtifactTabPage({ id }: { id: string }) {
  // The library names the tab; asked for here too when this tab is the first thing opened (a link, a reload).
  useArtifactLibrary();
  return (
    <div className="artifact-tab-page">
      <ArtifactDocumentView artifactId={id} />
    </div>
  );
}
