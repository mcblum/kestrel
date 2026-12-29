// The UI's modules for a test, compiled by Vite. Compiling them is most of what a test that draws the app costs, so the
// tests of one file share one Vite server and what it compiled. Each `freshModules()` still evaluates the modules anew:
// a store or any other module state starts empty and nothing passes from one test to the next.
import { fileURLToPath } from 'node:url';
import { createServer, createServerModuleRunner, type ViteDevServer } from 'vite';

export interface Modules {
  ssrLoadModule(path: string): Promise<Record<string, any>>;
  close(): Promise<void>;
}

let server: Promise<ViteDevServer> | undefined;

const shared = () => server ??= createServer({
  configFile: false,
  esbuild: { jsx: 'automatic' },
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  css: { postcss: { plugins: [] } },
});

// Not an `after` hook: a test may import this file itself, and the hook would then close the server with that test.
process.once('beforeExit', async () => {
  await (await server)?.close();
});

export async function freshModules(): Promise<Modules> {
  const runner = createServerModuleRunner((await shared()).environments.ssr, { hmr: false });
  return { ssrLoadModule: (path) => runner.import(path), close: () => runner.close() };
}
