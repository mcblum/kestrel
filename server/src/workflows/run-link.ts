// How an agent is given a run to name to the user: the Markdown link to its page, which a conversation draws as a link.
import { viewPath } from '@kestrel/navigation';
import type { Run } from '@kestrel/agent-contract/workflows';

type Linked = Pick<Run, 'id'> & { workflow: Pick<Run['workflow'], 'id' | 'name'>; input?: Pick<Run['input'], 'title'> };

/** `[Check the release](#/factories/w/…/runs/…)`: a run by its title once it has one, else by its workflow's name. */
export const runLink = (run: Linked): string =>
  `[${(run.input?.title || run.workflow.name).replace(/[\\[\]]/g, '\\$&')}](${viewPath({ kind: 'factories', workflow: run.workflow.id, run: run.id })})`;

/** What a message about a run ends with. */
export const runLinkLine = (run: Linked): string => ` Name it to the user as ${runLink(run)}, never by its id.`;
