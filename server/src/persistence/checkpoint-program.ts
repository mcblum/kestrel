// The program of the checkpoint thread (checkpoints.ts): the one place that waits for the disk on behalf of the SQLite
// database. Plain JavaScript in a string, so it is the same in a checkout, in the packaged app and in a worker node's
// bundle, with no second file to find. It does what it is told, one thing at a time, and answers.
//
// In:  { id, what: 'guard' | 'copy' | 'turn' | 'close' }
// Out: { id, turned? }          done
//      { id, failed: string }   it could not; the thread closes its connections and ends
//
// SQLite starts its log over inside the first save after everything in it was copied, and that save then waits for the
// disk (the log's header is synced before anything follows it). It cannot do so while another connection reads from the
// log. So `keeper` holds a read of it, and only a `turn`, made while no save runs, starts it over.
//
// A hold serves every connection to the database, in any process, but the holds of several threads would keep each other
// from emptying the log for good. So a thread whose turn was in vain lets go, until another emptied the log ('guard'
// again) or its own next try. Nothing is ever copied without a hold: a log copied whole, with nobody reading it, is
// started over by the next save.
export const CHECKPOINT_PROGRAM = `'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const { fsyncSync } = require('node:fs');
let writer, keeper;
const open = () => {
  const db = new DatabaseSync(new URL(workerData.url));
  db.exec('PRAGMA synchronous = NORMAL; PRAGMA wal_autocheckpoint = 0;');
  return db;
};
const letGo = () => { if (keeper.isTransaction) keeper.exec('COMMIT'); };
const hold = () => { letGo(); keeper.exec('BEGIN'); keeper.prepare('SELECT count(*) AS n FROM sqlite_schema').get(); };
const checkpoint = (how) => writer.prepare('PRAGMA wal_checkpoint(' + how + ')').get();
// A save that changes nothing. It puts a first page in the log, which the keeper can then read from.
const touch = () => {
  writer.exec('PRAGMA busy_timeout = 2000');
  try {
    const { user_version } = writer.prepare('PRAGMA user_version').get();
    writer.exec('PRAGMA user_version = ' + user_version);
  } finally {
    writer.exec('PRAGMA busy_timeout = 0');
  }
};
const work = {
  guard() { touch(); hold(); },
  // Copies what the log holds now into the database. Saves go on meanwhile. SQLite syncs the database only once all of
  // the log is copied, which under steady saves is in a turn: synced here, a turn has next to nothing left to wait for.
  copy() { hold(); checkpoint('PASSIVE'); fsyncSync(workerData.fd); },
  // Copies the rest, empties the log and starts it again, unless someone else reads it. PASSIVE first: it does the waiting without the write lock.
  turn() {
    letGo();
    checkpoint('PASSIVE');
    const turned = checkpoint('TRUNCATE').busy === 0;
    if (turned) { touch(); hold(); }
    return { turned };
  },
};
const closeAll = () => {
  for (const db of [keeper, writer]) { try { if (db && db.isOpen) db.close(); } catch {} }
};
parentPort.on('message', ({ id, what }) => {
  if (what === 'close') { closeAll(); parentPort.close(); return; }
  try {
    if (!writer) { writer = open(); keeper = open(); }
    parentPort.postMessage({ id, ...work[what]() });
  } catch (error) {
    closeAll();
    parentPort.postMessage({ id, failed: String((error && error.message) || error) });
    parentPort.close();
  }
});
`;
