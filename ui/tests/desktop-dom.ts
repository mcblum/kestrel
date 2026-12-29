import { act } from 'react';
import { parseHTML } from 'linkedom';
import type { Root } from 'react-dom/client';
import { freshModules, type Modules } from './vite-modules.ts';

export async function withDesktopDOM(work: (vite: Modules, root: Root) => Promise<void>) {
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
  const vite = await freshModules();
  try {
    await work(vite, root);
  } finally {
    await act(() => root.unmount());
    await vite.close();
  }
}
