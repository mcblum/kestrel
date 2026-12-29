// A reporter for `node --test` that notes how long each test file took, its start and imports included (test-times.mjs).
// The runner reports tests, but completes each file as a test of its own, named by the file.
import { relative, resolve } from 'node:path';
import { note } from './test-times.mjs';

export default async function* times(events) {
  for await (const { type, data } of events) {
    if (type === 'test:complete' && data.nesting === 0 && data.file && resolve(data.name) === data.file) {
      note('file', relative(process.cwd(), data.file).replaceAll('\\', '/'), data.details.duration_ms / 1000);
    }
    // One for each file as well: the whole run's names none.
    if (type === 'test:summary' && !data.file) note('wall', 'files', data.duration_ms / 1000);
  }
  yield '';
}
