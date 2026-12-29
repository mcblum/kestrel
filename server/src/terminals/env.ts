/** The environment for the user's shell: theirs, without what Kestrel and Electron added for the server. */
export function terminalEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || key.startsWith('KESTREL_') || key.startsWith('ELECTRON_')) continue;
    out[key] = value;
  }
  return { ...out, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
}
