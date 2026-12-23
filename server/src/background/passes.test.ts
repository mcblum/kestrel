import { expect, it } from 'vitest';
import { Passes } from './passes.ts';
import { Runner } from './runner.ts';

it('counts only a pass that began after it was asked: one under way that ends well does not answer it, one that fails says so', async () => {
  const passes = new Passes();
  const releases: Array<(ok: boolean) => void> = [];
  const runner = new Runner({ registry: null, name: 'test', answer: 'under-way', failure: 'could not', onError: () => undefined, pass: async () => {
    const wentThrough = passes.begin();
    if (await new Promise<boolean>((resolve) => releases.push(resolve))) wentThrough();
  } });
  void runner.run(undefined);
  let answer: boolean | null = null;
  const asked = passes.fresh(() => runner.run(undefined)).then((ok) => (answer = ok));
  releases[0]!(true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(answer).toBeNull();
  releases[1]!(true);
  expect(await asked).toBe(true);
  // A pass queued behind the last one is let go before asking again.
  releases[2]?.(true);
  await runner.settled();
  const count = releases.length;
  const failed = passes.fresh(() => runner.run(undefined));
  releases[count]!(false);
  await new Promise((resolve) => setTimeout(resolve, 5));
  releases[count + 1]!(false);
  expect(await failed).toBe(false);
  await runner.close();
});
