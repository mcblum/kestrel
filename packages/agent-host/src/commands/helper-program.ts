// The program the command helper runs (command-helper.ts): a small Node process that starts commands for the server
// and answers over its IPC channel. Plain JavaScript in a string, run with `-e`, so it is the same in a checkout, in
// the packaged app and in a worker node's bundle, with no second file to find. It keeps nothing, logs nothing and is
// told each command, its environment and its input over the channel, never on its own command line.
//
// In:  { id, file, args, options, input }   start a command (options as execFile takes them)
//      { abort: id }                         end it: its caller has its answer already
//      { ping: number }                       is it still answering?
// Out: { id, mark }                          it started: which process it is (ProcessMark, orphan.ts)
//      { id, exited: true }                  the process ended; what it started may still hold its output
//      { id, out | err: Buffer }             what it printed, in pieces, once it ended
//      { id, done: true, error? }            it ended
//      { pong: number }                       it is
//
// Its signals are the server's to give: a stop of the whole group (a service manager, Ctrl+C) is left to the server,
// which may still need commands while it closes. When the channel closes, the server is gone: every command is ended
// (SIGTERM, then SIGKILL after a grace) and the helper with them.
export const HELPER_PROGRAM = `'use strict';
const { execFile } = require('node:child_process');
const { readFileSync } = require('node:fs');
const PIECE = 262144, GRACE_MS = 3000;
const running = new Map();
let gone = false;
for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) { try { process.on(name, () => {}); } catch {} }
process.on('uncaughtException', (error) => { console.error('[kestrel] the command helper failed: ' + ((error && (error.code || error.name)) || 'unknown')); process.exit(1); });
const say = (message) => { if (process.connected) process.send(message, () => {}); };
const pieces = (id, key, data) => { for (let at = 0; at < data.length; at += PIECE) say({ id, [key]: data.subarray(at, at + PIECE) }); };
const plain = (error, errorOutput) => {
  let message = String(error.message);
  if (!errorOutput.length && message.endsWith('\\n')) message = message.slice(0, -1);
  const out = { name: error.name, message };
  for (const key of ['code', 'errno', 'syscall', 'path', 'spawnargs', 'killed', 'signal', 'cmd']) if (error[key] !== undefined) out[key] = error[key];
  return out;
};
const end = (child, signal) => {
  try { child.kill(signal); } catch {}
  setTimeout(() => { if (child.exitCode === null && child.signalCode === null) try { child.kill('SIGKILL'); } catch {} }, GRACE_MS).unref();
};
const leaveIfDone = () => { if (gone && running.size === 0) process.exit(0); };
// Read before control returns to the event loop, which is what reaps a child: the id is still certainly its own.
const startOf = (pid) => {
  if (process.platform !== 'linux') return undefined;
  try { const stat = readFileSync('/proc/' + pid + '/stat', 'latin1'); return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]; } catch { return undefined; }
};
const start = ({ id, file, args, options, input }) => {
  let late;
  const finish = (error, out, err) => {
    clearTimeout(late);
    running.delete(id);
    pieces(id, 'out', out);
    pieces(id, 'err', err);
    say({ id, done: true, ...(error ? { error: plain(error, err) } : {}) });
    leaveIfDone();
  };
  let child;
  try {
    child = execFile(file, args, { ...options, encoding: 'buffer' }, finish);
  } catch (error) {
    return finish(error, Buffer.alloc(0), Buffer.alloc(0));
  }
  running.set(id, child);
  if (options.timeout > 0) { late = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, options.timeout + GRACE_MS); late.unref(); }
  if (child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  if (child.pid) {
    const begun = startOf(child.pid);
    say({ id, mark: { pid: child.pid, ...(begun ? { start: begun } : {}) } });
    child.once('exit', () => say({ id, exited: true }));
  }
};
process.on('message', (message) => {
  if (message.ping) return say({ pong: message.ping });
  if (message.abort !== undefined) { const child = running.get(message.abort); if (child) end(child, message.signal); return; }
  start(message);
});
process.on('disconnect', () => {
  gone = true;
  for (const child of running.values()) end(child, 'SIGTERM');
  setTimeout(() => process.exit(0), GRACE_MS + 500);
  leaveIfDone();
});
say({ ready: true });
`;
