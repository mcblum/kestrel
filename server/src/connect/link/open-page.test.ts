// Kestrel Connect's page that opens Kestrel, as this computer learns of it (service.ts `openPage`): read from the config,
// asked for once more when a service that had none may have been updated since, and never lost to a failed ask.
import { describe, expect, it } from 'vitest';
import { HttpConnectService } from './service.ts';

const PAGE = 'https://share.example.test/a/_/open';
const answer = (openPage?: unknown) => new Response(JSON.stringify({ relay: { path: '/api/v1/relay' }, oidc: { issuer: 'https://id.example.test' }, ...(openPage === undefined ? {} : { openPage }) }));

describe('the service’s page that opens Kestrel', () => {
  it('is taken from the config, and anything but a plain https page is none', async () => {
    const service = (openPage?: unknown) => new HttpConnectService('https://connect.example.test', async () => answer(openPage));
    expect((await service(PAGE).config()).openPage).toBe(PAGE);
    for (const none of [undefined, null, 'http://share.example.test/open', `${PAGE}#x`]) expect(await service(none).config()).not.toHaveProperty('openPage');
  });

  it('is found on a service updated since the config was first read, which a failed ask does not lose', async () => {
    const answers: (() => Response)[] = [() => answer(), () => { throw new TypeError('fetch failed'); }, () => answer(PAGE)];
    let asked = 0;
    const service = new HttpConnectService('https://connect.example.test', async () => answers[asked++]!());
    expect((await service.config()).openPage).toBeUndefined();
    await expect(service.config(true)).rejects.toThrow('fetch failed');
    expect((await service.config()).issuer).toBe('https://id.example.test');
    expect(asked).toBe(2);
    expect((await service.config(true)).openPage).toBe(PAGE);
    expect((await service.config()).openPage).toBe(PAGE);
    expect(asked).toBe(3);
  });
});
