// Plain HTTP to an `opencode serve` of OpenCode 2 (its `/api/...` routes, opencode 2.5.1): JSON requests
// that answer `{data, error, response}` as the 1.x SDK's calls do (client.ts `call` reads them), and the
// event stream (`/api/event`, server-sent events) as an async iterator. OpenCode 2's own client package
// brings its whole schema runtime with it; these few routes need only `fetch`.
export interface OpencodeEndpoint {
  /** The URL of the running OpenCode server. */
  url: string;
  /** Authorization header sent with each request. */
  authorization: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export type Answer<T> = { data?: T; error?: unknown; response?: Response };

export interface Request {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  query?: Obj;
  body?: unknown;
  signal?: AbortSignal;
}

/** An event frame larger than this is not read: the stream fails instead of growing without end. */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** OpenCode 2's query encoding: `location[directory]=…` for an object, a repeated key for a list. */
export function appendQuery(params: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined) return;
  if (value === null) return params.append(key, 'null');
  if (Array.isArray(value)) return value.forEach((item) => appendQuery(params, key, item));
  if (isObj(value)) return Object.entries(value).forEach(([child, item]) => appendQuery(params, `${key}[${child}]`, item));
  params.append(key, String(value));
}

export function requestUrl(base: string, path: string, query?: Obj): URL {
  const url = new URL(path.replace(/^\//, ''), base.endsWith('/') ? base : `${base}/`);
  for (const [key, value] of Object.entries(query ?? {})) appendQuery(url.searchParams, key, value);
  return url;
}

const segment = (value: string): string => encodeURIComponent(value);
/** A path with its ids escaped: `path`/api/session/${id}/prompt``. */
export function path(strings: TemplateStringsArray, ...ids: string[]): string {
  return strings.reduce((out, s, i) => out + s + (i < ids.length ? segment(ids[i]!) : ''), '');
}

export class Http {
  constructor(private readonly server: OpencodeEndpoint) {}

  private send(request: Request, accept: string): Promise<Response> {
    const headers: Record<string, string> = { Authorization: this.server.authorization, Accept: accept };
    if (request.body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(requestUrl(this.server.url, request.path, request.query), { method: request.method, headers, body: request.body === undefined ? undefined : JSON.stringify(request.body), signal: request.signal });
  }

  /** One request. An error answer (`{_tag, message}`) comes back as `error`; a failed connection rejects. */
  async json<T = unknown>(request: Request): Promise<Answer<T>> {
    const response = await this.send(request, 'application/json');
    const text = await response.text();
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    if (response.ok) {
      // A page where JSON belongs: not an OpenCode 2 server (its web app answers every unknown path).
      if (text && body === undefined) return { error: { name: 'NotJson', data: { message: `OpenCode answered ${request.path} with something that is not JSON.` } }, response };
      return { data: body as T, response };
    }
    const error = isObj(body) ? body : {};
    const message = typeof error.message === 'string' && error.message ? error.message : `HTTP ${response.status}`;
    return { error: { name: typeof error._tag === 'string' ? error._tag : 'HttpError', data: { message } }, response };
  }

  /** The frames of a server-sent event stream, each one's `data` parsed. Ends when the server closes it; throws when the read fails. */
  async *events(request: Request): AsyncGenerator<unknown> {
    const response = await this.send(request, 'text/event-stream');
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`OpenCode refused its event stream (HTTP ${response.status}).`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const next = await reader.read();
        buffer += decoder.decode(next.value, { stream: !next.done });
        if (buffer.length > MAX_FRAME_BYTES) throw new Error('OpenCode sent an event too large to read.');
        buffer = buffer.replace(/\r\n?/g, '\n');
        if (next.done && buffer) buffer += '\n\n';
        for (let cut = buffer.indexOf('\n\n'); cut >= 0; cut = buffer.indexOf('\n\n')) {
          const data = buffer
            .slice(0, cut)
            .split('\n')
            .flatMap((line) => (line.startsWith('data:') ? [line.slice(5).trimStart()] : []))
            .join('\n');
          buffer = buffer.slice(cut + 2);
          if (!data) continue;
          let frame: unknown;
          try {
            frame = JSON.parse(data);
          } catch {
            continue;
          }
          yield frame;
        }
        if (next.done) return;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
}
