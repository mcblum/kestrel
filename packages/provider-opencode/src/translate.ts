// OpenCode 2's event stream (`/api/event`, opencode 2.5.1) as OpenCode 1's events, the shapes the rest of
// the adapter reads (map.ts, asks.ts, mid-turn.ts, handle.ts). Pure: frames in, events out; it keeps only
// what the frames themselves say (which sessions are working, the calls by id, the asks waiting).
//
// What differs, and how it is carried over:
// - A frame is `{id, type, data}`; a 1.x event is `{type, properties}`.
// - A turn is an "execution": `session.execution.started`, then steps (`session.step.*`) with their text
//   (`session.text.*`) and tool calls (`session.tool.*`), then one of `session.execution.succeeded`,
//   `.failed` or `.interrupted`. OpenCode 2 never sends `session.idle`; it is made here from those three.
// - A user message is in the conversation once `session.inbox.delivered` names it; each step's assistant
//   message is said to answer the newest one, which is how a message sent mid-turn is seen to be read.
// - A sub-agent runs in the background: the `subagent` call returns at once and the parent's execution can
//   end before its children's. The parent is not said to be idle while a child still works; it is idle
//   when its own execution ends with no child working (the child's result starts another execution).
// - A question is a form (`form.created`, one field per question). Any other form (an MCP server asking for input)
//   has no card in Kestrel: it is handed back (`takeUnshown`) to be cancelled with the reason, so its tool does not wait.
import { v1Call, v1Permission, type V1Call } from './tools.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** How far up a chain of sub-agents is walked: a guard against a loop in what OpenCode reports, far above any real depth. */
const MAX_DEPTH = 64;

/** A 1.x event. */
export interface V1Event {
  type: string;
  properties: Obj;
}

interface Call extends V1Call {
  sessionID: string;
  messageID: string;
}

export interface FormField {
  key: string;
  multi: boolean;
}

const event = (type: string, properties: Obj): V1Event => ({ type, properties });
/** OpenCode 1's error for a turn that was stopped (turn-end.ts reads it as a stop, not a failure). */
const ABORTED: Obj = { name: 'MessageAbortedError', data: { message: 'The turn was aborted.' } };

/** An OpenCode 2 error (`{type, message}`) as a 1.x one (`{name, data: {message}}`). Its type is kept in the words: "provider.auth" says what to do. */
export function v1Error(error: unknown): Obj {
  const e = isObj(error) ? error : {};
  const type = str(e.type);
  const message = str(e.message) || type || 'OpenCode reported an error it did not describe';
  return { name: type || 'UnknownError', data: { message: type && type !== 'unknown' && !message.includes(type) ? `${message} (${type})` : message } };
}

/** A finished call's text, and its pictures as 1.x attachments. */
export function v1Output(content: unknown): { output: string; attachments: Obj[] } {
  const items = list(content).filter(isObj);
  return {
    output: items.filter((c) => c.type === 'text').map((c) => str(c.text)).join('\n'),
    attachments: items.filter((c) => c.type === 'file' && str(c.uri).startsWith('data:')).map((c) => ({ url: str(c.uri), mime: str(c.mime), filename: str(c.name) })),
  };
}

/** A question form's fields as 1.x questions. */
export function v1Questions(fields: unknown): Obj[] {
  return list(fields).filter(isObj).map((f) => ({
    question: str(f.description) || str(f.title),
    header: str(f.title),
    multiple: f.type === 'multiselect',
    options: list(f.options).filter(isObj).map((o) => ({ label: str(o.label) || str(o.value), description: str(o.description) })),
  }));
}

/** 1.x answers (a list of labels per question, in order) as a form's answer; a question left unanswered is left out. */
export function formAnswer(fields: readonly FormField[], answers: unknown): Obj {
  const given = list(answers);
  const out: Obj = {};
  fields.forEach((field, i) => {
    const labels = list(given[i]).filter((a): a is string => typeof a === 'string' && a !== '');
    if (labels.length === 0) return;
    out[field.key] = field.multi ? labels : labels.join(', ');
  });
  return out;
}

/** A permission ask's metadata as decide.ts reads it: the one file an edit names, and its diff. */
function askMetadata(action: string, resources: string[], metadata: Obj): Obj {
  const { filepath: _joined, ...rest } = metadata;
  const patches = list(metadata.files).filter(isObj).map((f) => str(f.patch)).filter(Boolean);
  const diff = str(metadata.diff) || patches.join('\n');
  // A patch names its files joined ("a, b"): only one file is a path.
  const filepath = action === 'edit' ? (resources.length === 1 ? resources[0]! : '') : str(metadata.filepath);
  return { ...rest, ...(filepath ? { filepath } : {}), ...(diff ? { diff } : {}) };
}

export class V2Translator {
  /** Sessions whose execution is running. */
  private readonly busy = new Set<string>();
  /** Child session -> the session that started it. */
  private readonly parents = new Map<string, string>();
  /** Sessions whose execution ended while a child still worked: not yet said to be idle. */
  private readonly held = new Set<string>();
  private readonly lastUser = new Map<string, string>();
  /** Inbox items by id: only a user's is a message of the conversation. */
  private readonly inbox = new Map<string, string>();
  private readonly calls = new Map<string, Call>();
  /** A call's tool name, said when its input starts streaming. */
  private readonly names = new Map<string, string>();
  private readonly asks = new Map<string, string>();
  private readonly forms = new Map<string, { sessionID: string; fields: FormField[] }>();
  /** Sessions the user stopped: not held back for their sub-agents when their execution ends. */
  private readonly stopped = new Set<string>();
  /** Forms Kestrel has no card for (an MCP server asking for input), to be cancelled with the reason. */
  private unshown: { sessionID: string; id: string }[] = [];

  /** The session a permission ask was raised in: its reply is addressed there. */
  askSession(requestID: string): string | null {
    return this.asks.get(requestID) ?? null;
  }

  /** A question form waiting for its answer. */
  form(formID: string): { sessionID: string; fields: FormField[] } | null {
    return this.forms.get(formID) ?? null;
  }

  settled(id: string): void {
    this.asks.delete(id);
    this.forms.delete(id);
  }

  isBusy(sessionID: string): boolean {
    return this.busy.has(sessionID);
  }

  /** Every session working now. */
  working(): string[] {
    return [...this.busy];
  }

  /** The forms seen since the last call that Kestrel cannot show. */
  takeUnshown(): { sessionID: string; id: string }[] {
    const forms = this.unshown;
    this.unshown = [];
    return forms;
  }

  private descendants(sessionID: string): string[] {
    return [...this.parents].filter(([, parent]) => parent === sessionID).flatMap(([child]) => [child, ...this.descendants(child)]);
  }

  /**
   * The user stops `sessionID`: which sessions to interrupt (it and every sub-agent under it that works), and what to
   * say at once when it was only being held for them. Until `resumed`, it is no longer held back for a sub-agent.
   */
  stop(sessionID: string): { interrupt: string[]; events: V1Event[] } {
    this.stopped.add(sessionID);
    const interrupt = [sessionID, ...this.descendants(sessionID)].filter((id) => this.busy.has(id));
    if (!this.held.delete(sessionID) || this.busy.has(sessionID)) return { interrupt, events: [] };
    return { interrupt, events: [event('session.error', { sessionID, error: ABORTED }), ...this.idle(sessionID)] };
  }

  /**
   * Whether `sessionID`, or a session above it, was stopped and not given work since: an execution it starts by itself
   * is not wanted (a sub-agent's result waking its parent, or a sub-agent that only starts after the stop).
   */
  wasStopped(sessionID: string): boolean {
    for (let id: string | undefined = sessionID, depth = 0; id !== undefined && depth < MAX_DEPTH; id = this.parents.get(id), depth += 1) if (this.stopped.has(id)) return true;
    return false;
  }

  /** Kestrel gives `sessionID` work again. */
  resumed(sessionID: string): void {
    this.stopped.delete(sessionID);
  }

  /** The stream is gone: every session that worked or was held is said to have failed with `message`, then to be idle. */
  lost(message: string): V1Event[] {
    const sessions = [...new Set([...this.busy, ...this.held])];
    this.busy.clear();
    this.held.clear();
    return sessions.flatMap((sessionID) => [event('session.error', { sessionID, error: { name: 'EventStreamLost', data: { message } } }), ...this.idle(sessionID)]);
  }

  private childrenBusy(sessionID: string): boolean {
    return [...this.parents].some(([child, parent]) => parent === sessionID && (this.busy.has(child) || this.childrenBusy(child)));
  }

  /** Sessions held back as idle whose children have all finished and which did not start again: `release` says they are idle. */
  overdue(): string[] {
    return [...this.held].filter((id) => !this.busy.has(id) && !this.childrenBusy(id));
  }

  /** The held session is idle after all (its child's result started nothing). */
  release(sessionID: string): V1Event[] {
    if (!this.held.delete(sessionID) || this.busy.has(sessionID)) return [];
    return this.idle(sessionID);
  }

  private idle(sessionID: string): V1Event[] {
    return [event('session.status', { sessionID, status: { type: 'idle' } }), event('session.idle', { sessionID })];
  }

  private ended(sessionID: string, before: V1Event[] = []): V1Event[] {
    this.busy.delete(sessionID);
    if (!this.stopped.has(sessionID) && this.childrenBusy(sessionID)) {
      this.held.add(sessionID);
      return before;
    }
    this.held.delete(sessionID);
    return [...before, ...this.idle(sessionID)];
  }

  private part(sessionID: string, messageID: string, part: Obj): V1Event {
    return event('message.part.updated', { sessionID, part: { messageID, sessionID, ...part } });
  }

  private toolPart(id: string, call: Call, state: Obj): V1Event {
    return this.part(call.sessionID, call.messageID, { id, callID: id, type: 'tool', tool: call.tool, state: { input: call.input, ...state } });
  }

  translate(frame: unknown): V1Event[] {
    if (!isObj(frame)) return [];
    const type = str(frame.type);
    const d = isObj(frame.data) ? frame.data : {};
    const sessionID = str(d.sessionID);
    const messageID = str(d.assistantMessageID);
    const at = typeof frame.created === 'number' ? frame.created : 0;
    switch (type) {
      case 'server.connected':
        return [event(type, {})];
      case 'session.created':
        if (str(d.parentID)) this.parents.set(sessionID, str(d.parentID));
        return [event(type, { info: { id: sessionID, parentID: str(d.parentID) || undefined, title: str(d.title) } })];
      case 'session.deleted':
        this.parents.delete(sessionID);
        return this.busy.has(sessionID) ? this.ended(sessionID) : [];
      case 'session.execution.started':
        this.busy.add(sessionID);
        this.held.delete(sessionID);
        return [event('session.status', { sessionID, status: { type: 'busy' } })];
      case 'session.execution.succeeded':
        return this.ended(sessionID);
      case 'session.execution.failed':
        return this.ended(sessionID, [event('session.error', { sessionID, error: v1Error(d.error) })]);
      case 'session.execution.interrupted':
        // The server is stopping: the process's end says so, and the turn is taken up again when it restarts.
        if (d.reason === 'shutdown') return [];
        return this.ended(sessionID, [event('session.error', { sessionID, error: ABORTED })]);
      case 'session.inbox.enqueued':
        this.inbox.set(str(d.inboxID), isObj(d.item) ? str(d.item.type) : '');
        return [];
      case 'session.inbox.cancelled':
        this.inbox.delete(str(d.inboxID));
        return [];
      case 'session.inbox.delivered': {
        const kind = this.inbox.get(str(d.inboxID)) ?? 'user';
        this.inbox.delete(str(d.inboxID));
        if (kind !== 'user') return [];
        this.lastUser.set(sessionID, str(d.inboxID));
        return [event('message.updated', { sessionID, info: { id: str(d.inboxID), role: 'user', sessionID } })];
      }
      case 'session.step.started': {
        const model = isObj(d.model) ? d.model : {};
        return [event('message.updated', { sessionID, info: { id: messageID, role: 'assistant', sessionID, parentID: this.lastUser.get(sessionID) ?? '', agent: str(d.agent), providerID: str(model.providerID), modelID: str(model.id) } })];
      }
      case 'session.step.ended':
        return [this.part(sessionID, messageID, { id: `${messageID}-step`, type: 'step-finish', cost: d.cost, tokens: d.tokens })];
      case 'session.text.started':
        return [this.part(sessionID, messageID, { id: `${messageID}-t${String(d.ordinal)}`, type: 'text', text: '' })];
      case 'session.text.delta':
        return [event('message.part.delta', { sessionID, messageID, partID: `${messageID}-t${String(d.ordinal)}`, field: 'text', delta: str(d.delta) })];
      case 'session.text.ended':
        return [this.part(sessionID, messageID, { id: `${messageID}-t${String(d.ordinal)}`, type: 'text', text: str(d.text), time: { end: at } })];
      case 'session.reasoning.started':
        return [this.part(sessionID, messageID, { id: `${messageID}-r${String(d.ordinal)}`, type: 'reasoning', text: '' })];
      case 'session.tool.input.started':
        // The call's name comes here and only here (2.5.1): `session.tool.called` carries the input without it.
        this.names.set(str(d.id), str(d.name));
        return [];
      case 'session.tool.called': {
        const name = str(d.name) || this.names.get(str(d.id)) || '';
        this.names.delete(str(d.id));
        const call: Call = { ...v1Call(name, isObj(d.input) ? d.input : {}), sessionID, messageID };
        this.calls.set(str(d.id), call);
        return [this.toolPart(str(d.id), call, { status: 'running' })];
      }
      case 'session.tool.success': {
        const call = this.calls.get(str(d.id));
        if (!call) return [];
        this.calls.delete(str(d.id));
        return [this.toolPart(str(d.id), call, { status: 'completed', ...v1Output(d.content), metadata: isObj(d.metadata) ? d.metadata : {} })];
      }
      case 'session.tool.failed': {
        const call = this.calls.get(str(d.id));
        if (!call) return [];
        this.calls.delete(str(d.id));
        const error = isObj(d.error) ? d.error : {};
        return [this.toolPart(str(d.id), call, { status: 'error', error: str(error.message) || str(error.type) || 'The call failed.' })];
      }
      case 'session.retry.scheduled': {
        const error = isObj(d.error) ? d.error : {};
        return [event('session.status', { sessionID, status: { type: 'retry', attempt: d.attempt, message: str(error.message) || str(error.type), next: d.at } })];
      }
      case 'session.compaction.started':
        return [this.part(sessionID, '', { id: `${sessionID}-compaction`, type: 'compaction' })];
      case 'session.compaction.ended':
        return [this.part(sessionID, '', { id: `${sessionID}-compacted`, type: 'step-finish', cost: d.cost, tokens: d.tokens }), event('session.compacted', { sessionID })];
      case 'session.compaction.failed':
        return [event('session.error', { sessionID, error: v1Error(d.error) })];
      case 'permission.asked': {
        const resources = list(d.resources).filter((r): r is string => typeof r === 'string');
        const source = isObj(d.source) ? d.source : {};
        this.asks.set(str(d.id), sessionID);
        return [event(type, { id: str(d.id), sessionID, permission: v1Permission(str(d.action)), patterns: resources, metadata: askMetadata(str(d.action), resources, isObj(d.metadata) ? d.metadata : {}), tool: { messageID: str(source.messageID), callID: str(source.id) } })];
      }
      case 'permission.replied':
        this.asks.delete(str(d.requestID));
        return [];
      case 'form.created': {
        const form = isObj(d.form) ? d.form : {};
        const metadata = isObj(form.metadata) ? form.metadata : {};
        if (!str(form.id)) return [];
        if (metadata.kind !== 'question') {
          this.unshown.push({ sessionID: str(form.sessionID), id: str(form.id) });
          return [];
        }
        const fields = list(form.fields).filter(isObj);
        this.forms.set(str(form.id), { sessionID: str(form.sessionID), fields: fields.map((f) => ({ key: str(f.key), multi: f.type === 'multiselect' })) });
        return [event('question.asked', { id: str(form.id), sessionID: str(form.sessionID), questions: v1Questions(fields) })];
      }
      case 'form.replied':
      case 'form.cancelled':
        this.forms.delete(str(d.id));
        return [];
      default:
        return [];
    }
  }
}

/** One stored message (`GET /api/session/{id}/message`) as 1.x's `{info, parts}`; null for one that is not the user's or the assistant's. */
export function v1Message(sessionID: string, message: unknown): { info: Obj; parts: Obj[] } | null {
  if (!isObj(message)) return null;
  const id = str(message.id);
  if (message.type === 'user') return { info: { id, role: 'user', sessionID }, parts: [{ id: `${id}-t0`, type: 'text', text: str(message.text), messageID: id, sessionID }] };
  if (message.type !== 'assistant') return null;
  const model = isObj(message.model) ? message.model : {};
  const base = { messageID: id, sessionID };
  const parts = list(message.content).filter(isObj).flatMap((item, i): Obj[] => {
    if (item.type === 'text') return [{ ...base, id: `${id}-t${i}`, type: 'text', text: str(item.text), time: { end: 0 } }];
    if (item.type !== 'tool') return [];
    const state = isObj(item.state) ? item.state : {};
    const call = v1Call(str(item.name), isObj(state.input) ? state.input : {});
    const callID = str(item.id) || `${id}-c${i}`;
    const error = isObj(state.error) ? state.error : {};
    const end = state.status === 'completed' ? { status: 'completed', ...v1Output(state.content) } : state.status === 'error' ? { status: 'error', error: str(error.message) || str(error.type) } : null;
    return end ? [{ ...base, id: callID, callID, type: 'tool', tool: call.tool, state: { input: call.input, ...end } }] : [];
  });
  return { info: { id, role: 'assistant', sessionID, providerID: str(model.providerID), modelID: str(model.id), ...(isObj(message.error) ? { error: v1Error(message.error) } : {}) }, parts };
}
