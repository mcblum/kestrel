// A workflow run an agent named by its id ("resume run cfae4d7f"), drawn as a link that says what the run is called: an
// id tells a person nothing (Matt, 2027-01). `runRefs` finds what may be a run's id in the text, whole or its first
// eight characters, and `RunRef` draws it: a link when it is a run this account has, else the text as written.
import type { ReactNode } from 'react';
import { viewPath, type View } from '@kestrel/navigation';
import type { Run } from '@kestrel/agent-contract/workflows';
import { useFactoriesOn } from '../factoriesSwitch.ts';
import { runTitle } from '../factories/floorModel.ts';
import { linkTo } from '../factories/links.ts';
import { openView } from '../route.ts';
import { useApp } from '../store.ts';

/** The element a possible run id becomes, which Markdown draws with `RunRef`. */
export const RUN_REF = 'run-ref';

const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?';
/** Not inside a longer word, a path, an address or another id. */
const IN_TEXT = new RegExp(`(?<![\\w/#@.-])${ID}(?![\\w/@-]|\\.\\w)`, 'g');
const WHOLE = new RegExp(`^${ID}$`);

interface Node {
  type: string;
  value?: string;
  children?: Node[];
  data?: { hName: string; hProperties: { inline: boolean }; hChildren: { type: 'text'; value: string }[] };
}

/** `inline`: the id was written as inline code, which it stays when it names no run. */
const refNode = (id: string, inline = false): Node => ({ type: 'runRef', data: { hName: RUN_REF, hProperties: { inline }, hChildren: [{ type: 'text', value: id }] } });

function splitText(node: Node): Node[] {
  const text = node.value ?? '';
  const parts: Node[] = [];
  let from = 0;
  for (const found of text.matchAll(IN_TEXT)) {
    if (found.index > from) parts.push({ type: 'text', value: text.slice(from, found.index) });
    parts.push(refNode(found[0]));
    from = found.index + found[0].length;
  }
  if (!parts.length) return [node];
  if (from < text.length) parts.push({ type: 'text', value: text.slice(from) });
  return parts;
}

/** The remark plugin: possible run ids in running text and in inline code. A link's own words and code blocks stay as they are. */
export function runRefs() {
  const walk = (node: Node): void => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    node.children = node.children.flatMap((child) => {
      if (child.type === 'text') return splitText(child);
      if (child.type === 'inlineCode' && WHOLE.test(child.value ?? '')) return [{ ...child, ...refNode(child.value!, true) }];
      walk(child);
      return [child];
    });
  };
  return walk;
}

/** The run an id names, whole or by its start; undefined when none or more than one does. */
export function runNamed<R extends Pick<Run, 'id'>>(runs: readonly R[], id: string): R | undefined {
  const found = runs.filter((run) => run.id.startsWith(id));
  return found.length === 1 ? found[0] : undefined;
}

const NO_RUNS: readonly Run[] = [];

export function RunRef({ children, inline = false }: { children?: ReactNode; inline?: boolean }) {
  const id = typeof children === 'string' ? children : '';
  const on = useFactoriesOn();
  const run = useApp((s) => (on && id ? runNamed(s.workflows?.runs ?? NO_RUNS, id) : undefined));
  const title = useApp((s) => (run ? runTitle(run, s.pullRequests) : ''));
  if (!run) return inline ? <code>{children}</code> : <>{children}</>;
  const view: View = { kind: 'factories', workflow: run.workflow.id, run: run.id };
  return <a title={`Open this run of ${run.workflow.name} (${id})`} {...linkTo((newTab) => openView(view, newTab), view)}>{title}</a>;
}

/** An agent's one plain line (a question, a headline) with the runs it names as links. Nothing else in it is Markdown. */
export function RunWords({ text }: { text: string }) {
  return <>{splitText({ type: 'text', value: text }).map((part, i) => {
    const id = part.data?.hChildren[0]?.value;
    return id ? <RunRef key={i}>{id}</RunRef> : part.value;
  })}</>;
}
