// The feed drawn from the real store against a server that is a function here, for its tests (feed.test.ts,
// feed-reviews.test.ts). `type('', text)` writes in the dialog that is open.
import assert from 'node:assert/strict';
import { act, createElement as h, Fragment } from 'react';
import type { ChatMessage, SessionView, WorkspaceState } from '@kestrel/agent-contract/core';
import { withDesktopDOM } from './desktop-dom.ts';

export const now = Date.now();
export const MIN = 60_000;
export const session = (id: string, title: string, patch: Partial<SessionView> = {}): SessionView => ({
  id, title, agent: 'codex', state: 'done', note: '', startedIn: 'shop', startedFolderId: null, landedIn: null, worktreePath: null, branch: null,
  worktreeDiscarded: false, groupId: null, createdAt: now - 90 * MIN, updatedAt: now - 10 * MIN, filing: { projectId: 'shop', status: 'started', discarded: false },
  folderId: null, tags: [], request: null, ...patch,
}) as SessionView;
export const said = (id: string, patch: Partial<ChatMessage>): ChatMessage => ({ id, author: 'agent', time: '', text: '', ...patch });
export const asked: ChatMessage = { id: 'u', author: 'you', time: '', text: 'Go', turnEndedAt: now } as ChatMessage;

export const permission = (id: string) => said(`m-${id}`, { input: { id, kind: 'approval', title: 'Clear the staging table?', detail: 'psql -c "TRUNCATE rows;"', options: [{ id: 'yes', label: 'Allow once', role: 'primary' }, { id: 'no', label: 'Deny', role: 'deny' }] } as ChatMessage['input'] });
export const waiting = (cardId: string) => session('ask', 'Clean up', { state: 'attention', note: 'Needs you · Clear the staging table?', pendingInputIds: [cardId], updatedAt: now - 30 * MIN });
export const thin = session('thin', 'Tidy the folder');

export const state = (sessions: SessionView[], patch: Partial<WorkspaceState> = {}): WorkspaceState => ({
  machines: [], projects: [{ id: 'shop', name: 'Shop', folders: [] }], groups: [], sessions, links: [], trees: { ungrouped: [] }, pins: [],
  archived: { projects: [], sessions: [], groups: [] }, workstreams: [], archivedWorkstreams: [], waits: [], ...patch,
}) as unknown as WorkspaceState;

export class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket | null = null;
  readyState = 1;
  binaryType = '';
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onopen = null;
  onclose = null;
  onerror = null;
  constructor() { FakeSocket.last = this; }
  send(): void {}
  close(): void {}
}

export interface Asked { path: string; body: any }
export type Reply = { status?: number; body?: unknown };

export interface Feed {
  /** A button of the dialog that is open over the page. */
  pressOver: (label: string | RegExp) => Promise<void>;
  over: () => Element | null;
  asked: Asked[];
  push: (sessions: SessionView[], patch?: Partial<WorkspaceState>) => Promise<void>;
  seen: (ids: string[]) => Promise<void>;
  /** What each session's conversation holds now, and what the server answers to a write. */
  conversations: Record<string, ChatMessage[]>;
  server: { answer: (asked: Asked) => Reply | Promise<Reply> };
  /** A post on the page, not one that is on its way out of it. */
  post: (words: string) => Element | undefined;
  /** What Review handled posts shows for these words. */
  handled: (words: string) => Promise<string>;
  /** The toasts there are, newest last. */
  toasts: () => string[];
  press: (words: string, label: string) => Promise<void>;
  type: (words: string, text: string) => Promise<void>;
  load: (path: string) => Promise<any>;
  remount: () => Promise<void>;
  text: () => string;
}

export const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 15)); });

export async function withFeed(work: (feed: Feed) => Promise<void>): Promise<void> {
  await withDesktopDOM(async (vite, root) => {
    const asked: Asked[] = [];
    const conversations: Feed['conversations'] = {};
    const server: Feed['server'] = { answer: () => ({ body: { outcome: 'sent' } }) };
    Object.assign(window, { __KESTREL__: { port: 1, token: 't' } });
    Object.assign(globalThis, {
      WebSocket: FakeSocket, Element: window.Element, HTMLElement: window.HTMLElement,
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
      Image: class { naturalWidth = 1200; naturalHeight = 800; onload: (() => void) | null = null; set src(_: string) { queueMicrotask(() => this.onload?.()); } },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      fetch: async (url: string, init?: { method?: string; body?: string }) => {
        const path = url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '');
        if (init?.method && init.method !== 'GET') {
          const call = { path, body: init.body ? JSON.parse(init.body) : undefined };
          if (path === '/api/ui-state') return new Response('{}');
          asked.push(call);
          const { status = 200, body } = await server.answer(call);
          return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body ?? {}), { status });
        }
        if (/^\/api\/sessions\/[^/]+\/(raw|media)\b/.test(path)) return new Response(new Blob(['picture'], { type: 'image/png' }));
        const id = /^\/api\/sessions\/([^/?]+)/.exec(path)?.[1];
        if (id && conversations[id]) return new Response(JSON.stringify({ session: { id }, messages: conversations[id], files: [], agentOutput: '' }));
        return new Response(JSON.stringify({ error: 'not here' }), { status: 404 });
      },
    });
    let pictures = 0;
    URL.createObjectURL = () => `blob:picture-${++pictures}`;
    URL.revokeObjectURL = () => {};
    const { ToastHost } = await vite.ssrLoadModule('/src/components/ToastHost.tsx');
    const { FeedPage } = await vite.ssrLoadModule('/src/feed/FeedPage.tsx');
    const { useApp } = await vite.ssrLoadModule('/src/store.ts');
    const Page = () => {
      const workspace = useApp((s: { workspace: WorkspaceState | null }) => s.workspace);
      return h(Fragment, null, workspace && h(FeedPage, { workspace }), h(ToastHost));
    };
    const send = (message: unknown) => act(() => FakeSocket.last!.onmessage!({ data: JSON.stringify(message) }));
    const post = (words: string) => [...document.querySelectorAll('.feed-post:not([hidden])')].find((el) => el.textContent!.includes(words));
    window.HTMLElement.prototype.close = function () { this.removeAttribute('open'); };
    Object.assign(globalThis, { innerWidth: 1280, innerHeight: 900 });
    const over = () => document.querySelector('dialog[open]');
    const feed: Feed = {
      over,
      pressOver: async (label) => {
        const all = [...(over()?.querySelectorAll('button') ?? [])];
        const button = all.find((b) => { const name = b.textContent!.trim() || (b.getAttribute('aria-label') ?? ''); return typeof label === 'string' ? name === label : label.test(name); });
        assert.ok(button, `"${label}" in the dialog: ${all.map((b) => b.textContent).join(' | ')}`);
        await act(async () => { button.click(); });
        await settle();
      },
      asked, conversations, server, post,
      toasts: () => [...document.querySelectorAll('.toast.note')].map((el) => el.querySelector('.toast-text')!.textContent! + (el.querySelector('.toast-undo') ? ' [Undo]' : '')),
      handled: async (words) => {
        const button = (label: string) => [...document.querySelectorAll<HTMLElement>('.feed-page button')].find((b) => b.textContent === label);
        await act(async () => { button('Review handled posts')?.click(); });
        await settle();
        const found = [...document.querySelectorAll('.feed-post:has(.feed-handled)')].find((el) => el.textContent!.includes(words))?.textContent ?? '';
        await act(async () => { button('Close handled posts')?.click(); });
        return found;
      },
      push: async (sessions, patch) => { await send({ type: 'state', state: state(sessions, patch) }); await settle(); },
      seen: async (ids) => { await send({ type: 'seen', seen: Object.fromEntries(ids.map((id) => [id, now + MIN])) }); await settle(); },
      press: async (words, label) => {
        const button = [...(post(words)?.querySelectorAll('button') ?? [])].find((b) => b.textContent!.trim() === label);
        assert.ok(button, `"${label}" on the post "${words}"`);
        await act(async () => { button.click(); });
        await settle();
      },
      type: async (words, text) => {
        const box = (words ? post(words)! : over()!).querySelector('textarea')!;
        await act(() => {
          const key = Object.keys(box).find((k) => k.startsWith('__reactProps'))!;
          (box as unknown as Record<string, { onChange: (e: unknown) => void }>)[key]!.onChange({ target: { value: text } });
        });
      },
      load: (path) => vite.ssrLoadModule(path),
      remount: async () => { await act(() => root.render(null)); await act(() => root.render(h(Page))); await settle(); },
      text: () => document.querySelector('.feed-page')!.textContent!,
    };
    await act(() => root.render(h(Page)));
    await feed.seen([]);
    await work(feed);
  });
}
