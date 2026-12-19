// What the pages read about artifacts and workflows (docs/designs/kestrel-artifacts.md, section 10): a workflow's scripts
// and the version its next run uses, what a run kept and made, a session's outputs, and Changes between two versions.
// Shapes only, shared by the server's routes (artifacts/routes.ts) and the window.
import type { ArtifactKind } from '@kestrel/agent-contract/shared/artifacts';

/** One script a workflow runs, as its page lists it (section 10, "On a workflow"). */
export interface WorkflowScript {
  name: string;
  /** The artifact, or null when the factory has none by that name yet. */
  artifactId: string | null;
  /** The version the next run will use, or null. */
  version: number | null;
  versionId: string | null;
  kind: ArtifactKind | null;
  /** A version that waits for the user's approval, when one does. */
  awaiting: { version: number; versionId: string } | null;
  removed: boolean;
}

/** What a run kept or made, by stage (section 10, "on a run"). */
export interface RunArtifacts {
  /** The versions it kept when it started, by the name its definition writes. */
  used: { name: string; artifactId: string | null; version: number | null; versionId: string | null }[];
  /** What its stages saved, each under the stage that made it. */
  made: { name: string; artifactId: string; version: number; versionId: string; stage: string; kind: ArtifactKind }[];
}

/** One output of a session (its own saves and those of the sessions under it). */
export interface SessionOutput {
  name: string;
  artifactId: string;
  version: number;
  versionId: string;
  kind: string;
  session: string;
  at: number;
}

/** Changes between two versions: the unified diff for text, sizes and hashes otherwise. */
export interface ArtifactChanges {
  from: number;
  to: number;
  diff?: string;
  bytes?: { from: { size: number; sha256: string }; to: { size: number; sha256: string } };
}

