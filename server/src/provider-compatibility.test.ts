import { expect, it } from 'vitest';
import { readCompatibility } from './provider-compatibility.ts';

it('reads only the exact release and platform, including beta releases', async () => {
  const feed = { schema: 1, release: '1.2.3-beta.1', platform: 'win32-x64', results: [] };
  const read = (value: unknown) => readCompatibility(feed.release, feed.platform, 'https://example.test/base', async url => {
    expect(String(url)).toBe('https://example.test/base/compatibility/1.2.3-beta.1/win32-x64.json');
    return Response.json(value);
  });
  expect(await read(feed)).toEqual(feed);
  await expect(read({ ...feed, platform: 'darwin-arm64' })).rejects.toThrow();
  await expect(read({ ...feed, release: '1.2.3' })).rejects.toThrow();
  await expect(read({ ...feed, results: [null] })).rejects.toThrow();
});

it('distinguishes an unpublished platform from a temporary failure', async () => {
  const read = (status: number) => readCompatibility('1.2.3', 'linux-x64', 'https://example.test',
    async () => new Response(null, { status }));
  expect(await read(404)).toBeUndefined();
  await expect(read(503)).rejects.toThrow('unavailable');
});
