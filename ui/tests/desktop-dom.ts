import { act } from 'react';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { createServer, type ViteDevServer } from 'vite';
import type { Root } from 'react-dom/client';

export async function withDesktopDOM(work: (vite: ViteDevServer, root: Root) => Promise<void>) {
  const { window, document } = parseHTML('<html><body><main></main></body></html>');
  const storage = () => {
    const values = new Map<string, string>();
    return { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) };
  };
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: storage(), sessionStorage: storage() });
  // linkedom has no layout or native modal implementation.
  Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.closest('[hidden]') ? null : document.body; } });
  window.HTMLElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.querySelector('main')!);
  const vite = await createServer({ configFile: false, esbuild: { jsx: 'automatic' }, root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } });
  try {
    await work(vite, root);
  } finally {
    await act(() => root.unmount());
    await vite.close();
  }
}
