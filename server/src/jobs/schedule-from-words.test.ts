import { expect, it } from 'vitest';
import { titleProviders } from '../agents/title-providers.ts';
import { jobsRoute } from './routes.ts';
import { scheduleFromWords } from './schedule-from-words.ts';
import type { JobsService } from './service.ts';

const text = 'Every other Tuesday at 2am';
const now = Date.parse('2026-12-09T14:00Z');

it('uses one scripted side query and preserves the original description', async () => {
  expect(await scheduleFromWords(text, 'UTC', now, titleProviders('scripted'))).toEqual({ schedule: {
    rule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU;BYHOUR=2;BYMINUTE=0', from: '2026-12-15T02:00', zone: 'UTC', said: text,
  } });
});

it.each([
  ['Here you go:\nFREQ=DAILY\n2026-12-10T02:00', /could not turn/],
  ['FREQ=DAILY;COUNT=4\n2026-12-10T02:00', /supported/],
  ['FREQ=MINUTELY;INTERVAL=5\n2026-12-10T02:00', /15 minutes/],
])('refuses %j', async (reply, reason) => {
  let calls = 0;
  const result = await scheduleFromWords(text, 'UTC', now, [{
    name: 'scripted', agent: 'claude', schedule: async (_instruction, data) => {
      expect(JSON.parse(data).text).toBe(text);
      calls++;
      return reply;
    },
  }]);
  expect(calls).toBe(1);
  expect(result).toEqual({ reason: expect.stringMatching(reason) });
});

it('points at the manual fields without a provider', async () => {
  expect(await scheduleFromWords(text, 'UTC', now)).toEqual({ reason: expect.stringContaining('Set by hand') });
});

it('returns a three-occurrence preview without accessing the job service', async () => {
  const service = new Proxy({} as JobsService, { get: () => { throw new Error('The preview must not access the job book.'); } });
  const result = await jobsRoute(['api', 'jobs', 'schedule-from-words'], 'POST', async () => ({ text, zone: 'UTC' }), service, titleProviders('scripted'));
  expect(result).toEqual({ status: 200, body: {
    schedule: expect.objectContaining({ said: text, zone: 'UTC' }),
    words: 'Every other Tuesday at 02:00',
    upcoming: Array.from({ length: 3 }, () => expect.objectContaining({ id: expect.any(String), at: expect.any(Number) })),
  } });
});
