// A text field is one short line unless its author says otherwise, which suits a title and not a message. An agent that
// writes a workflow whose field fills a message, and says nothing of its size, gets a field of several lines. Only for
// what an agent proposes: a stored definition, and a field whose author set `multiline` or `max`, stay as written.
import { FIELD_TEXT_MAX, FIELD_LINE_MAX } from './workflow-fields.ts';
import { refsIn } from './workflow-steps.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(obj) : []);

/** The steps whose prompt is the body of what they send. */
const MESSAGE_ACTIONS: readonly unknown[] = ['notify', 'ticket-comment', 'create-ticket', 'request-comment'];
/** What a step takes as one line: a field that also fills one of these stays one line. */
const ONE_LINE_PARAMS = ['title', 'id', 'key', 'dedupKey', 'label', 'ticket', 'in'] as const;

const refsOfText = (text: unknown): string[] => (typeof text === 'string' ? refsIn(text) : []);
const oneLineRefs = (step: Obj): string[] => ONE_LINE_PARAMS.flatMap((name) => refsOfText(step[name]));

/** The references that fill message bodies and no one-line value. */
function messageRefs(stages: Obj): Set<string> {
  const bodies: string[] = [];
  const lines: string[] = [];
  for (const [id, stage] of Object.entries(stages)) {
    if (!obj(stage)) continue;
    if (obj(stage.does)) {
      if (MESSAGE_ACTIONS.includes(stage.does.action)) bodies.push(...refsOfText(stage.prompt));
      lines.push(...oneLineRefs(stage.does));
    }
    // In a step after a stage, `this.field` is the stage's own.
    const own = (ref: string): string => ref.replace(/^this\./, `${id}.`);
    for (const step of list(stage.after)) {
      bodies.push(...refsOfText(step.text).map(own));
      lines.push(...oneLineRefs(step).map(own));
    }
  }
  const narrow = new Set(lines);
  return new Set(bodies.filter((ref) => !narrow.has(ref)));
}

/**
 * A proposed definition with its unsized message fields made several lines; anything that is not a definition is given
 * back as it is. Called by the parser (`WorkflowKnown.proposed`), once the text it came as is within its size.
 */
export function withRoomForMessages(def: unknown): unknown {
  if (!obj(def) || !obj(def.stages)) return def;
  const refs = messageRefs(def.stages);
  const roomy = (fields: unknown, prefix: string): unknown => (Array.isArray(fields)
    ? fields.map((f: unknown) => (obj(f) && f.kind === 'text' && f.multiline === undefined && f.max === undefined && refs.has(`${prefix}${String(f.id)}`) ? { ...f, multiline: true } : f))
    : fields);
  const stages = Object.fromEntries(Object.entries(def.stages).map(([id, stage]) => [id, obj(stage) ? {
    ...stage,
    ...(stage.form !== undefined ? { form: roomy(stage.form, `${id}.`) } : {}),
    ...(stage.outputs !== undefined ? { outputs: roomy(stage.outputs, `${id}.`) } : {}),
  } : stage]));
  return { ...def, ...(def.options !== undefined ? { options: roomy(def.options, '') } : {}), stages };
}

/** The sizes of a text field in the format's words (`WORKFLOW_FORMAT_WORDS`). */
export const TEXT_FIELD_WORDS = `A text field takes one line of at most ${FIELD_LINE_MAX} characters unless it says "multiline": true, which takes several lines and at most ${FIELD_TEXT_MAX} characters; "max" sets a lower limit, and a longer answer is refused, never cut. Use multiline for anything that fills a message, a comment or a description; one proposed there with neither multiline nor max is made multiline. Kestrel's own notification keeps the first 1,000 characters of a message. Tell whoever fills a field the limit it has.`;
