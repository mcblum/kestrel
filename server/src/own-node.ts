// In the desktop app the server runs on Electron's own Node: Electron reads ELECTRON_RUN_AS_NODE=1 when it starts and
// behaves as plain Node instead of opening a window (app/server-process.mjs). Electron reads it only at start, so
// the server has no further use for it, but everything the server starts would inherit it: the terminal's shells,
// agents and the commands they run, `open -a` for "Open in" (which passes its environment on to the app it starts).
// Any Electron program started that way (VS Code, Cursor, Slack, Kestrel itself) comes up as a bare Node process with
// no window, so it seems to do nothing.
//
// So it is taken out of the server's environment first thing (index.ts and node.ts import this module before
// anything else), and given back only where Kestrel runs its own executable as Node on purpose: `ownNodeEnv`.

const VARIABLE = 'ELECTRON_RUN_AS_NODE';

/** Take the variable out of `env`; says whether it was there. */
export function takeElectronRunAsNode(env: NodeJS.ProcessEnv): boolean {
  const had = env[VARIABLE] !== undefined;
  delete env[VARIABLE];
  return had;
}

const onElectron = takeElectronRunAsNode(process.env);

/**
 * The environment for running Kestrel's own executable (`process.execPath`) as Node: `env` with the variable when the
 * server itself runs on Electron's Node, so that executable starts as Node rather than as the app.
 */
export function ownNodeEnv(env: NodeJS.ProcessEnv, electron: boolean = onElectron): NodeJS.ProcessEnv {
  return electron ? { ...env, [VARIABLE]: '1' } : env;
}
