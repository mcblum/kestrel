// The records only a phone reads, written at most every `PHONE_RECORDS_MS` (held.ts), on a real desk: quitting
// through `KestrelConnect.close()` writes what waits while the link is still up.
import { afterEach, describe, expect, it } from 'vitest';
import { createProject } from '../../project-store.ts';
import { openRecord, tagOf } from '../account-key.ts';
import { PHONE_RECORDS_MS } from './held.ts';
import { account, closeDesks } from './two-desks.ts';

afterEach(closeDesks);

describe("the phone's records, on a desk that quits", () => {
  it('quitting writes the index that waits for its time, before the link goes', async () => {
    const a = await account({}, { phoneRecordsMs: PHONE_RECORDS_MS });
    a.mini.fake.script = (turn) => turn.emit({ type: 'message', id: `a${turn.n}`, text: 'done', delta: 'done', done: true });
    const project = await createProject(a.mini.workspace, { name: 'Shop' });
    const first = await a.mini.runtime.start({ agent: 'claude', projectId: project.id, prompt: 'one' });
    await a.mini.settle();
    await a.mini.desk.held!.run();
    const key = a.mini.desk.keys.ready()!;
    const indexId = tagOf(key.idKey, `index|${a.mini.id()}`);
    const sessions = () => {
      const record = a.service.held.records.get(indexId)!;
      return (openRecord(key.adk, record.body, 'record', record.id, record.generation) as { sessions: { id: string }[] }).sessions.map((s) => s.id);
    };
    expect(sessions()).toEqual([first.id]);

    // A second session within the 30 s: its head goes, the index waits.
    const second = await a.mini.runtime.start({ agent: 'codex', projectId: project.id, prompt: 'two' });
    await a.mini.settle();
    await a.mini.desk.held!.run();
    expect(sessions()).toEqual([first.id]);

    await a.mini.desk.close();
    expect(sessions().sort()).toEqual([first.id, second.id].sort());
  });
});
