// A client for an OpenCode 2 server (`/api/...`, opencode 2.5.1) that takes the calls the adapter makes of
// OpenCode 1's SDK client and answers in its shapes, so one adapter speaks to both (client.ts picks by the
// server's `major`). Only the calls Kestrel makes are here. What is translated on the way:
//
// - Every request that is about a folder carries it as `location[directory]`.
// - A model, an effort and an agent belong to the session in OpenCode 2, not to a prompt: before a prompt
//   the session is switched when they changed.
// - `session.summarize` answered once OpenCode 1 had compacted; `compact` answers at once, so this waits
//   for the compaction's own end on the event stream.
// - `session.prompt` waited for the answer; here the answer is collected from the event stream.
// - Events are translated by translate.ts; its 1.x ids for asks and questions are answered where
//   OpenCode 2 wants them (a session's permission request, a session's form).
import { setTimeout as delay } from 'node:timers/promises';
import type { OpencodeServer } from '../process.ts';
import { v2SessionRules } from './config.ts';

/** Kestrel's own MCP server's name (config.ts `KESTREL_SERVER`; not imported, to keep this folder free of the 1.x modules). */
const KESTREL_SERVER = 'kestrel';
import { Http, path, type Answer } from './http.ts';
import { isTransportFailure, withinGrace } from '../transport.ts';
import { formAnswer, v1Error, v1Message, V2Translator, type V1Event } from './translate.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** How long a session whose sub-agents have all finished may take to start again before it is said to be idle. */
export const CHILD_RESULT_WAIT_MS = 5_000;
/** How long Kestrel's own MCP server may be missing from the list or "pending" before the session is told what OpenCode says. */
const MCP_SETTLE_MS = 10_000;
const MCP_POLL_MS = 250;
/**
 * OpenCode 2 loads its providers and models after it starts listening, and some providers' lists come from the network
 * a second or more later (Bedrock, Ollama, an OpenAI-compatible endpoint), with no word when the last has arrived. So
 * the list counts as loaded once the same models have been listed for this long; until then OpenCode's own default can
 * be a model of whichever provider happened to load first.
 */
export const MODELS_QUIET_MS = 3_000;
/** How long the model list may stay empty or keep changing after a start before it is taken as it is. */
export const MODELS_SETTLE_MS = 12_000;
const MODELS_POLL_MS = 250;
/** How long the user's configuration is waited for, beside the model list and never in its way (`configuredModel`). */
export const CONFIG_WAIT_MS = 2_000;
const DEFAULT_MODEL_WAIT_MS = 4_000;
const PAGE = 200;
/** Pages read of one list before giving up on its end: a guard, not a limit anyone should meet. */
const MAX_PAGES = 500;

const failed = (message: string): Answer<never> => ({ error: { name: 'KestrelError', data: { message } } });
/** The `data` of an OpenCode 2 envelope (`{data}` or `{location, data}`), keeping an error as it is. */
const unwrap = <T>(answer: Answer<unknown>, pick: (data: unknown) => T): Answer<T> => (answer.error !== undefined ? { error: answer.error, response: answer.response } : { data: pick(isObj(answer.data) ? answer.data.data : undefined), response: answer.response });

/** An OpenCode 2 session as a 1.x one: its folder is `directory`. */
const v1Session = (info: unknown): Obj | undefined => (isObj(info) ? { ...info, directory: isObj(info.location) ? str(info.location.directory) : '' } : undefined);

interface PromptBody {
  sessionID: string;
  agent?: string;
  model?: { providerID: string; modelID: string } | string;
  variant?: string;
  parts?: readonly Obj[];
}

/** 1.x prompt parts (`text`, and `file` with a URL) as OpenCode 2's `{text, files}`. */
export function v2Prompt(parts: readonly Obj[] = []): { text: string; files?: Obj[] } {
  const text = parts.filter((p) => p.type === 'text').map((p) => str(p.text)).join('\n\n');
  const files = parts.filter((p) => p.type === 'file' && str(p.url)).map((p) => ({ uri: str(p.url), ...(str(p.filename) ? { name: str(p.filename) } : {}) }));
  return { text, ...(files.length ? { files } : {}) };
}

/** A 1.x model (`{providerID, modelID}` or `provider/model`) as OpenCode 2's reference; null when there is none. */
export function v2Model(model: PromptBody['model'], variant?: string): Obj | null {
  const cut = typeof model === 'string' ? model.indexOf('/') : -1;
  const split = typeof model === 'string' ? (cut > 0 ? { providerID: model.slice(0, cut), modelID: model.slice(cut + 1) } : null) : (model ?? null);
  if (!split || !split.providerID || !split.modelID) return null;
  return { id: split.modelID, providerID: split.providerID, ...(variant ? { variant } : {}) };
}

/** `GET /api/model` and `GET /api/provider` as 1.x's `provider.list`: every provider that has a usable model is "connected". */
export function v1Providers(models: unknown, providers: unknown): Obj {
  const names = new Map(list(providers).filter(isObj).map((p) => [str(p.id), str(p.name)]));
  const byProvider = new Map<string, Obj>();
  for (const m of list(models).filter(isObj)) {
    const provider = str(m.providerID);
    const capabilities = isObj(m.capabilities) ? m.capabilities : {};
    const variants = Object.fromEntries(list(m.variants).filter(isObj).map((v) => [str(v.id), {}]).filter(([id]) => id));
    byProvider.set(provider, { ...(byProvider.get(provider) ?? {}), [str(m.id)]: { id: str(m.id), name: str(m.name), status: str(m.status), capabilities: { toolcall: capabilities.tools !== false }, variants, limit: m.limit } });
  }
  const all = [...byProvider].map(([id, entries]) => ({ id, name: names.get(id) || id, models: entries }));
  return { all, connected: all.map((p) => p.id) };
}

/** `GET /api/mcp` (`[{name, status: {status, error}}]`) as 1.x's `mcp.status` (`{name: {status, error}}`). */
export function v1McpStatus(servers: unknown): Obj {
  return Object.fromEntries(list(servers).filter(isObj).map((s) => [str(s.name), isObj(s.status) ? s.status : { status: 'unknown' }]));
}

interface Watcher {
  /** True when this frame was what it waited for. */
  frame(frame: Obj): boolean;
  /** The stream ended without it. */
  gone(reason: string): void;
}

export const STREAM_LOST = "OpenCode's event stream ended, so Kestrel could no longer follow what it was doing.";
/** How long OpenCode may take to answer an interrupt Kestrel sent by itself before the client is given no more work. */
export const INTERRUPT_CONFIRM_MS = 10_000;
export const INTERRUPT_UNCONFIRMED = 'OpenCode did not confirm that it stopped the work the user had stopped, so Kestrel could not safely give it more.';
/** Said to a tool whose request for input Kestrel has no card for. */
export const FORM_NOT_SHOWN = 'Kestrel cannot show this request for input to the user, so it was cancelled. Carry on without it, or say what you need in your reply.';
/** How long a compaction may take before Kestrel stops waiting for its end. */
export const COMPACTION_WAIT_MS = 15 * 60_000;

/** Events pushed as they come, read one at a time. */
class Queue<T> {
  private readonly items: T[] = [];
  private wake: (() => void) | null = null;
  private over: { error?: unknown } | null = null;

  push(item: T): void {
    this.items.push(item);
    this.wake?.();
  }

  end(error?: unknown): void {
    this.over ??= error === undefined ? {} : { error };
    this.wake?.();
  }

  async *read(): AsyncGenerator<T> {
    for (;;) {
      while (this.items.length) yield this.items.shift()!;
      if (this.over) {
        if (this.over.error !== undefined) throw this.over.error;
        return;
      }
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = null;
    }
  }
}

export interface V2ClientOptions {
  /** How long an interrupt Kestrel sent by itself may go unanswered (INTERRUPT_CONFIRM_MS; shorter in tests). */
  interruptConfirmMs?: number;
  /** How long the model list must stay the same to count as loaded (MODELS_QUIET_MS; shorter in tests). */
  modelsQuietMs?: number;
  /** How long the model list is waited for at most (MODELS_SETTLE_MS; shorter in tests). */
  modelsSettleMs?: number;
}

/**
 * The model the user's OpenCode configuration names, as `provider/model`, from `GET /api/config` (its documents, lowest
 * priority first; `model` is `provider/model#variant` or `{providerID, model}`); null when none says. Only that field is
 * read: the documents also carry the user's MCP servers' environment, which is never kept or logged.
 */
export function configuredModelOf(documents: unknown): string | null {
  let found: string | null = null;
  for (const doc of isObj(documents) ? list(documents.data) : list(documents)) {
    const model = isObj(doc) && isObj(doc.info) ? doc.info.model : undefined;
    if (typeof model === 'string' && model.indexOf('/') > 0) found = model.split('#')[0]!;
    else if (isObj(model) && str(model.providerID) && str(model.model)) found = `${str(model.providerID)}/${str(model.model)}`;
  }
  return found;
}

/** One model of `GET /api/model` as `provider/model`, to tell one list from another. */
const modelKey = (m: unknown): string => (isObj(m) ? `${str(m.providerID)}/${str(m.id)}` : '');

export function v2Client(server: Pick<OpencodeServer, 'url' | 'authorization'>, directory?: string, options: V2ClientOptions = {}) {
  const http = new Http(server);
  const translator = new V2Translator();
  const location = directory === undefined ? {} : { location: { directory } };
  /** What each session was last switched to, so a prompt switches only on a change. */
  const applied = new Map<string, { model?: string; agent?: string }>();
  /** Raw frames are shown to these until one says it is done (a compaction's end); all are told when the stream is gone. */
  const watchers = new Set<Watcher>();
  /** Where translated events go while a stream is open: an event made outside it (a stop) is put there. */
  let out: Queue<V1Event> | null = null;

  const seen = (frame: unknown): void => {
    if (!isObj(frame)) return;
    for (const watcher of [...watchers]) if (watcher.frame(frame)) watchers.delete(watcher);
  };
  const interrupt = (sessionID: string): Promise<Answer<unknown>> => http.json({ method: 'POST', path: path`/api/session/${sessionID}/interrupt` });
  /**
   * This client's life: over once its event stream has ended, or an interrupt Kestrel sent by itself could not be
   * confirmed. A client that is over takes no more work (the reason is the answer), its stream is closed, and every
   * request of its own still on its way is cancelled; the session's handle then ends the process and starts another.
   */
  const life = new AbortController();
  let retired: string | null = null;
  const retire = (reason: string): void => {
    retired ??= reason;
    life.abort();
  };
  /** Interrupts Kestrel sent by itself (a stopped session started again) that OpenCode has not answered yet. */
  const settling = new Set<Promise<unknown>>();
  const interruptAgain = (sessionID: string): void => {
    const signal = AbortSignal.any([life.signal, AbortSignal.timeout(options.interruptConfirmMs ?? INTERRUPT_CONFIRM_MS)]);
    const sent: Promise<unknown> = http
      .json({ method: 'POST', path: path`/api/session/${sessionID}/interrupt`, signal })
      // Refused, unanswered in time, or cut off: whether OpenCode will still act on it cannot be known, and one acted on
      // late would stop fresh work. So this client is given no more.
      .then((answer) => void (answer.error !== undefined && retire(INTERRUPT_UNCONFIRMED)), () => retire(INTERRUPT_UNCONFIRMED))
      .finally(() => settling.delete(sent));
    settling.add(sent);
  };
  /**
   * Kestrel gives the session work again. Every interrupt still on its way is waited for first: one that OpenCode took
   * after the new work had started would stop the new work instead of the old. The wait is bounded (each interrupt has
   * its time, and all are cancelled when the stream ends); a client that is over answers with why instead.
   */
  async function resume(sessionID: string): Promise<Answer<never> | null> {
    while (settling.size && !retired) await Promise.all([...settling]);
    if (retired) return failed(retired);
    translator.resumed(sessionID);
    return null;
  }

  /** A bounded GET of one list (`/api/model`, `/api/provider`): its items, or null when it failed or did not answer by `until`. */
  async function listBy(listPath: string, until: number): Promise<unknown[] | null> {
    const signal = AbortSignal.any([life.signal, AbortSignal.timeout(Math.max(1, until - Date.now()))]);
    const answer = await http.json({ method: 'GET', path: listPath, query: location, signal }).catch(() => null);
    return answer && answer.error === undefined ? (isObj(answer.data) ? list(answer.data.data) : []) : null;
  }

  /** The model the user's configuration names (`configuredModelOf`), asked once within `until`; null when none or not answered. */
  async function configuredModel(until: number): Promise<string | null> {
    const signal = AbortSignal.any([life.signal, AbortSignal.timeout(Math.max(1, until - Date.now()))]);
    const answer = await http.json({ method: 'GET', path: '/api/config', query: location, signal }).catch(() => null);
    return answer && answer.error === undefined ? configuredModelOf(answer.data) : null;
  }

  /**
   * One wait per server until OpenCode has loaded its models: the same models listed for `modelsQuietMs` (not merely
   * the same number twice, which a provider still fetching its list can give), or `modelsSettleMs` is up. The deadline
   * holds for every request and its answer (one OpenCode never answers is cancelled at it), and the list as it was last
   * answered is taken then. The session's start and its first prompt share it, so a server that never answers holds
   * them `modelsSettleMs` once, not once each; only the picker (`again`) asks afresh after one that failed. When the
   * user's configuration names a model (`configuredModelOf`), the wait also holds until that model is listed: OpenCode's
   * default is that model once its provider has loaded, and another one until then. Otherwise it is a heuristic:
   * OpenCode says nothing when its last provider has loaded, so a provider slower than the quiet time can still be
   * missed here (the picker waits for more, `pickerModels`).
   */
  let modelsLoaded: Promise<Answer<unknown[]>> | null = null;
  let modelsFailed = false;
  function loadedModels(again = false): Promise<Answer<unknown[]>> {
    if (modelsLoaded && !(again && modelsFailed)) return modelsLoaded;
    modelsFailed = false;
    const quietMs = options.modelsQuietMs ?? MODELS_QUIET_MS;
    const until = Date.now() + (options.modelsSettleMs ?? MODELS_SETTLE_MS);
    const loaded = (async (): Promise<Answer<unknown[]>> => {
      // Asked beside the list, with a deadline of its own: a configuration that is slow to answer never takes the list's time.
      const configured = configuredModel(Math.min(until, Date.now() + CONFIG_WAIT_MS));
      let last: unknown[] | null = null;
      let listed: string | null = null;
      let since = Date.now();
      for (;;) {
        const signal = AbortSignal.any([life.signal, AbortSignal.timeout(Math.max(1, until - Date.now()))]);
        let answer: Answer<unknown>;
        try {
          answer = await http.json({ method: 'GET', path: '/api/model', query: location, signal });
        } catch (error) {
          if (last) return { data: last };
          return failed(signal.aborted ? `OpenCode did not list its models within ${Math.round((options.modelsSettleMs ?? MODELS_SETTLE_MS) / 1000)} seconds.` : `OpenCode could not list its models: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (answer.error !== undefined) return last ? { data: last } : { error: answer.error, response: answer.response };
        const models = isObj(answer.data) ? list(answer.data.data) : [];
        last = models;
        const keys = models.map(modelKey);
        const key = [...keys].sort().join('\n');
        if (key !== listed) [listed, since] = [key, Date.now()];
        if (Date.now() >= until) return { data: models };
        if (models.length > 0 && Date.now() - since >= quietMs) {
          const meant = await configured;
          if (meant === null || keys.includes(meant)) return { data: models };
        }
        await delay(Math.min(MODELS_POLL_MS, Math.max(0, until - Date.now())));
      }
    })();
    modelsLoaded = loaded;
    void loaded.then((answer) => void (modelsLoaded === loaded && answer.error !== undefined && (modelsFailed = true)));
    return loaded;
  }

  /**
   * The models and providers for the picker. It runs in the background on a throwaway server, so it can wait longer
   * than a session's first prompt may: past the quiet time while a provider OpenCode lists (`/api/provider` names every
   * configured one from the start) has no model yet, within `modelsSettleMs` of being asked. A provider whose models
   * never come is taken as it is then. The models are read afresh on every call after the first wait, so nothing is
   * kept from it.
   */
  async function pickerModels(): Promise<Answer<{ models: unknown[]; providers: unknown[] }>> {
    const until = Date.now() + (options.modelsSettleMs ?? MODELS_SETTLE_MS);
    const waited = !modelsLoaded || modelsFailed;
    const loaded = await loadedModels(true);
    if (loaded.error !== undefined) return { error: loaded.error, response: loaded.response };
    let models = (waited ? loaded.data : await listBy('/api/model', until)) ?? loaded.data ?? [];
    for (;;) {
      const providers = (await listBy('/api/provider', until)) ?? [];
      const withModels = new Set(models.map((m) => (isObj(m) ? str(m.providerID) : '')));
      const waiting = providers.some((p) => isObj(p) && str(p.id) && !withModels.has(str(p.id)));
      if (!waiting || Date.now() >= until) return { data: { models, providers } };
      await delay(Math.min(MODELS_POLL_MS, Math.max(0, until - Date.now())));
      models = (await listBy('/api/model', until)) ?? models;
    }
  }

  /**
   * Switches the session to the prompt's model and agent when they are not what it was last switched to. A session's
   * first prompt with no model (the user's Default) waits until OpenCode has loaded its models, so OpenCode's default is
   * chosen from all of them and not from whichever provider loaded first. When they cannot be listed in time the prompt
   * still goes, and OpenCode chooses as it would have.
   */
  async function prepare(body: PromptBody): Promise<Answer<unknown> | null> {
    const over = await resume(body.sessionID);
    if (over) return over;
    const now = applied.get(body.sessionID) ?? {};
    const model = v2Model(body.model, body.variant);
    if (!model && now.model === undefined) await loadedModels();
    const key = model ? JSON.stringify(model) : undefined;
    if (model && key !== now.model) {
      const answer = await http.json({ method: 'POST', path: path`/api/session/${body.sessionID}/model`, body: { model } });
      if (answer.error !== undefined) return answer;
    }
    if (body.agent && body.agent !== now.agent) {
      const answer = await http.json({ method: 'POST', path: path`/api/session/${body.sessionID}/agent`, body: { agent: body.agent } });
      if (answer.error !== undefined) return answer;
    }
    applied.set(body.sessionID, { model: key ?? now.model, agent: body.agent ?? now.agent });
    return null;
  }

  async function promptAsync(body: PromptBody): Promise<Answer<unknown>> {
    return (await prepare(body)) ?? unwrap(await http.json({ method: 'POST', path: path`/api/session/${body.sessionID}/prompt`, body: v2Prompt(body.parts) }), (data) => data);
  }

  /** Every page of a list, following its cursor. */
  async function pages(request: { path: string; query: Obj }): Promise<Answer<unknown[]>> {
    const found: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await http.json({ method: 'GET', path: request.path, query: cursor === undefined ? request.query : { limit: request.query.limit, cursor } });
      if (answer.error !== undefined) return { error: answer.error, response: answer.response };
      const body = isObj(answer.data) ? answer.data : {};
      found.push(...list(body.data));
      const next = isObj(body.cursor) ? str(body.cursor.next) : '';
      if (!next || list(body.data).length === 0) break;
      cursor = next;
    }
    return { data: found };
  }

  /** The stream of 1.x events. The first comes once OpenCode has opened the stream. */
  function subscribe(_input?: unknown, listen: { signal?: AbortSignal } = {}): { stream: AsyncGenerator<V1Event> } {
    const queue = new Queue<V1Event>();
    const timers = new Set<NodeJS.Timeout>();
    const release = (sessionID: string): void => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (translator.overdue().includes(sessionID)) for (const out of translator.release(sessionID)) queue.push(out);
      }, CHILD_RESULT_WAIT_MS);
      timer.unref();
      timers.add(timer);
    };
    out = queue;
    void (async () => {
      let failure: unknown;
      try {
        for await (const frame of http.events({ method: 'GET', path: '/api/event', signal: listen.signal ? AbortSignal.any([listen.signal, life.signal]) : life.signal })) {
          seen(frame);
          for (const event of translator.translate(frame)) queue.push(event);
          translator.overdue().forEach(release);
          // A stopped session that starts again by itself (a sub-agent's result came in), or a sub-agent under it that
          // only starts now, is stopped too.
          const d = isObj(frame) && isObj(frame.data) ? frame.data : {};
          if (isObj(frame) && frame.type === 'session.execution.started' && translator.wasStopped(str(d.sessionID))) interruptAgain(str(d.sessionID));
          for (const form of translator.takeUnshown()) void http.json({ method: 'DELETE', path: path`/api/session/${form.sessionID}/form/${form.id}`, query: { message: FORM_NOT_SHOWN } }).catch(() => undefined);
        }
      } catch (error) {
        failure = error;
      } finally {
        timers.forEach((timer) => clearTimeout(timer));
        if (out === queue) out = null;
        // The stream is this client's ears: without it the client is over, whatever ended it.
        const why = retired ?? STREAM_LOST;
        retire(why);
        // Nothing more will be heard: what was waited for is told so, and the reader is told the stream is gone.
        const lost = listen.signal?.aborted !== true;
        for (const watcher of [...watchers]) watcher.gone(why);
        watchers.clear();
        if (lost) for (const event of translator.lost(why)) queue.push(event);
        // A connection cut can end the stream or make the read throw (fetch's own "fetch failed"), whichever comes first:
        // either way the reason says the stream ended, with what the read said after it.
        const cause = failure instanceof Error ? failure.message : failure !== undefined ? String(failure) : '';
        queue.end(lost ? new Error(why === STREAM_LOST && cause ? `${STREAM_LOST} (${cause})` : why, failure !== undefined ? { cause: failure } : undefined) : undefined);
      }
    })();
    return { stream: queue.read() };
  }

  /** One prompt, waited for: its text and tokens from the events of its execution. */
  async function prompt(body: PromptBody): Promise<Answer<{ info: Obj; parts: Obj[] }>> {
    const abort = new AbortController();
    const texts: string[] = [];
    const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
    let error: Obj | null = null;
    const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    try {
      const frames = http.events({ method: 'GET', path: '/api/event', signal: abort.signal });
      const first = await frames.next();
      if (first.done) return failed('OpenCode closed its event stream at once.');
      const sent = await promptAsync(body);
      if (sent.error !== undefined) return { error: sent.error, response: sent.response };
      let finished = false;
      for await (const frame of frames) {
        const d = isObj(frame) && isObj(frame.data) ? frame.data : {};
        if (!isObj(frame) || str(d.sessionID) !== body.sessionID) continue;
        if (frame.type === 'session.text.ended') texts.push(str(d.text));
        if (frame.type === 'session.step.ended' && isObj(d.tokens)) {
          const cache = isObj(d.tokens.cache) ? d.tokens.cache : {};
          tokens.input += n(d.tokens.input);
          tokens.output += n(d.tokens.output);
          tokens.reasoning += n(d.tokens.reasoning);
          tokens.cache.read += n(cache.read);
          tokens.cache.write += n(cache.write);
        }
        if (frame.type === 'session.execution.failed') error = v1Error(d.error);
        if (frame.type === 'session.execution.interrupted') error = { name: 'MessageAbortedError', data: { message: 'The ask was stopped.' } };
        finished = frame.type === 'session.execution.succeeded';
        if (finished || error) break;
      }
      // Only OpenCode saying the execution succeeded makes an answer: a stream that just ends has not given one.
      if (!finished && !error) return failed(`${STREAM_LOST} It had not finished answering.`);
      return { data: { info: { tokens, ...(error ? { error } : {}) }, parts: texts.map((text) => ({ type: 'text', text })) } };
    } catch (cause) {
      return failed(`${STREAM_LOST} It had not finished answering (${cause instanceof Error ? cause.message : String(cause)}).`);
    } finally {
      abort.abort();
    }
  }

  /**
   * Starts a compaction and answers when it has ended (or its execution has), the stream is gone, or the time is up.
   * The time runs from before the request, and a request OpenCode has not answered by then (or when the stream goes)
   * is cancelled: nothing here waits on anything that can no longer be heard from.
   */
  async function summarize(body: { sessionID: string }): Promise<Answer<unknown>> {
    if (!out) return failed(STREAM_LOST);
    const cancel = new AbortController();
    let watcher!: Watcher;
    let lose!: (answer: Answer<unknown>) => void;
    const lost = new Promise<Answer<unknown>>((resolve) => (lose = resolve));
    const ended = new Promise<Answer<unknown>>((resolve) => {
      watcher = {
        frame(frame) {
          const d = isObj(frame.data) ? frame.data : {};
          if (str(d.sessionID) !== body.sessionID) return false;
          if (frame.type === 'session.compaction.failed') return resolve({ error: v1Error(d.error) }), true;
          const over = frame.type === 'session.compaction.ended' || frame.type === 'session.execution.succeeded' || frame.type === 'session.execution.failed' || frame.type === 'session.execution.interrupted';
          if (over) resolve({ data: true });
          return over;
        },
        gone: (reason) => lose(failed(reason)),
      };
      watchers.add(watcher);
    });
    const timeout = delay(COMPACTION_WAIT_MS, undefined, { signal: cancel.signal, ref: false }).then(
      () => failed(`OpenCode did not finish compacting within ${COMPACTION_WAIT_MS / 60_000} minutes.`),
      () => failed(STREAM_LOST),
    );
    try {
      const posted = (async () => {
        const over = await resume(body.sessionID);
        if (over) return over;
        return http.json({ method: 'POST', path: path`/api/session/${body.sessionID}/compact`, body: {}, signal: cancel.signal });
      })().catch((error: unknown) => {
        const answer = failed(error instanceof Error ? error.message : String(error));
        // A broken connection: wait a little for the stream's word (the reader may not have noticed yet), so the
        // compaction fails for the stream ending rather than for "fetch failed" (transport.ts).
        return isTransportFailure(error) ? withinGrace([lost, ended], () => answer) : answer;
      });
      // Whichever comes first: OpenCode's answer to the request, the compaction's own end (its events can come before
      // the request is answered, and they settle it: the request is then cancelled), the stream going, or the time
      // running out.
      const taken = await Promise.race([posted.then((answer) => ({ answer })), ended.then((result) => ({ result })), lost, timeout]);
      if ('result' in taken) return taken.result;
      if (!('answer' in taken)) return taken;
      if (taken.answer.error !== undefined) return taken.answer;
      return await Promise.race([ended, lost, timeout]);
    } finally {
      cancel.abort();
      watchers.delete(watcher);
    }
  }

  /** OpenCode's word on its MCP servers, once Kestrel's own is no longer still connecting. */
  async function mcpStatus(): Promise<Answer<Obj>> {
    const until = Date.now() + MCP_SETTLE_MS;
    for (;;) {
      const answer = unwrap(await http.json({ method: 'GET', path: '/api/mcp', query: location }), v1McpStatus);
      const own = (answer.data ?? {})[KESTREL_SERVER];
      // OpenCode 2 connects its servers after it starts listening: until then the list is empty, then "pending".
      const pending = !isObj(own) || own.status === 'pending';
      if (answer.error !== undefined || !pending || Date.now() >= until) return answer;
      await delay(MCP_POLL_MS);
    }
  }

  return {
    event: { subscribe: async (input?: unknown, listen?: { signal?: AbortSignal }) => subscribe(input, listen) },
    provider: {
      /** Every connected provider's models, once OpenCode has loaded them (`pickerModels`). */
      async list(): Promise<Answer<Obj>> {
        const listed = await pickerModels();
        if (listed.error !== undefined) return { error: listed.error, response: listed.response };
        return { data: v1Providers(listed.data!.models, listed.data!.providers) };
      },
    },
    config: {
      /** Only what Kestrel reads of it: the model OpenCode would use, as `provider/model`, once it has loaded its models (before, it names a model of whichever provider loaded first). */
      async get(): Promise<Answer<Obj>> {
        // Not listed in time: OpenCode's default is still asked, as it would have been.
        await loadedModels();
        const until = Date.now() + DEFAULT_MODEL_WAIT_MS;
        for (;;) {
          const answer = unwrap(await http.json({ method: 'GET', path: '/api/model/default', query: location }), (model) => (isObj(model) && str(model.providerID) && str(model.id) ? { model: `${str(model.providerID)}/${str(model.id)}` } : {}));
          if (answer.error !== undefined || answer.data?.model !== undefined || Date.now() >= until) return answer;
          await delay(MODELS_POLL_MS);
        }
      },
    },
    command: { list: async (): Promise<Answer<unknown[]>> => unwrap(await http.json({ method: 'GET', path: '/api/command', query: location }), list) },
    mcp: { status: mcpStatus },
    permission: {
      async reply(body: { requestID: string; reply: string; message?: string }): Promise<Answer<unknown>> {
        const sessionID = translator.askSession(body.requestID);
        if (!sessionID) return failed('OpenCode is no longer waiting for that answer.');
        translator.settled(body.requestID);
        return http.json({ method: 'POST', path: path`/api/session/${sessionID}/permission/${body.requestID}/reply`, body: { decision: body.reply, ...(body.message ? { message: body.message } : {}) } });
      },
    },
    question: {
      async reply(body: { requestID: string; answers: unknown }): Promise<Answer<unknown>> {
        const form = translator.form(body.requestID);
        if (!form) return failed('OpenCode is no longer waiting for that answer.');
        translator.settled(body.requestID);
        return http.json({ method: 'POST', path: path`/api/session/${form.sessionID}/form/${body.requestID}/reply`, body: { answer: formAnswer(form.fields, body.answers) } });
      },
      async reject(body: { requestID: string }): Promise<Answer<unknown>> {
        const form = translator.form(body.requestID);
        if (!form) return failed('OpenCode is no longer waiting for that answer.');
        translator.settled(body.requestID);
        return http.json({ method: 'DELETE', path: path`/api/session/${form.sessionID}/form/${body.requestID}` });
      },
    },
    session: {
      create: async (body: { title?: string; permission?: unknown } = {}): Promise<Answer<Obj | undefined>> =>
        unwrap(await http.json({ method: 'POST', path: '/api/session', body: { ...(body.title ? { title: body.title } : {}), ...location, ...(body.permission === undefined ? {} : { permissions: v2SessionRules(body.permission) }) } }), v1Session),
      get: async (body: { sessionID: string }): Promise<Answer<Obj | undefined>> => unwrap(await http.json({ method: 'GET', path: path`/api/session/${body.sessionID}` }), v1Session),
      update: (body: { sessionID: string; permission?: unknown; title?: string }): Promise<Answer<unknown>> =>
        http.json({ method: 'PATCH', path: path`/api/session/${body.sessionID}`, body: { ...(body.title ? { title: body.title } : {}), ...(body.permission === undefined ? {} : { permissions: v2SessionRules(body.permission) }) } }),
      delete: (body: { sessionID: string }): Promise<Answer<unknown>> => http.json({ method: 'DELETE', path: path`/api/session/${body.sessionID}` }),
      fork: async (body: { sessionID: string }): Promise<Answer<Obj | undefined>> => unwrap(await http.json({ method: 'POST', path: path`/api/session/${body.sessionID}/fork`, body: {} }), v1Session),
      /**
       * Stops the session and every sub-agent under it that works (OpenCode 2 interrupts only the session named). A
       * session whose own execution had ended and was only waited on for its sub-agents is said to be idle at once.
       */
      async abort(body: { sessionID: string }): Promise<Answer<unknown>> {
        const stop = translator.stop(body.sessionID);
        for (const event of stop.events) out?.push(event);
        const answers = await Promise.all((stop.interrupt.length ? stop.interrupt : [body.sessionID]).map(interrupt));
        return answers.find((answer) => answer.error !== undefined) ?? answers[0]!;
      },
      promptAsync,
      prompt,
      summarize,
      async command(body: PromptBody & { command: string; arguments?: string }): Promise<Answer<unknown>> {
        return (await prepare(body)) ?? http.json({ method: 'POST', path: path`/api/session/${body.sessionID}/command`, body: { name: body.command, text: body.arguments ?? '' } });
      },
      /** Which sessions are working, as 1.x said it: `{sessionID: {type: 'busy'}}`. */
      status: async (): Promise<Answer<Obj>> =>
        unwrap(await http.json({ method: 'GET', path: '/api/session/active' }), (active) => Object.fromEntries(Object.keys(isObj(active) ? active : {}).map((id) => [id, { type: 'busy' }]))),
      async messages(body: { sessionID: string }): Promise<Answer<Obj[]>> {
        const all = await pages({ path: path`/api/session/${body.sessionID}/message`, query: { limit: PAGE, order: 'asc' } });
        if (all.error !== undefined) return { error: all.error, response: all.response };
        return { data: (all.data ?? []).flatMap((m) => v1Message(body.sessionID, m) ?? []) };
      },
    },
    experimental: {
      session: {
        /** Every root session of every folder, archived ones too, in one answer: a second page (a `cursor`) is empty. */
        async list(body: { cursor?: unknown } = {}): Promise<Answer<Obj[]>> {
          if (body.cursor !== undefined) return { data: [] };
          const found = new Map<string, Obj>();
          for (const archived of ['false', 'true']) {
            const all = await pages({ path: '/api/session', query: { limit: PAGE, parentID: 'null', archived } });
            if (all.error !== undefined) return { error: all.error, response: all.response };
            for (const listed of all.data ?? []) {
              const session = v1Session(listed);
              if (session) found.set(str(session.id), session);
            }
          }
          return { data: [...found.values()] };
        },
      },
    },
  };
}

export type V2Client = ReturnType<typeof v2Client>;
