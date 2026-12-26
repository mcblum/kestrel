// What the service's config says it can do, as this computer reads it (service.ts): that a record's version is never
// used twice, which re-sealing waits for (reseal.ts).
import { describe, expect, it } from 'vitest';
import { HttpConnectService } from './service.ts';

const answer = (held?: unknown) => new Response(JSON.stringify({ relay: { path: '/api/v1/relay' }, oidc: { issuer: 'https://id.example.test' }, ...(held === undefined ? {} : { held }) }));
const serviceWith = (...held: unknown[]) => new HttpConnectService('https://connect.example.test', async () => answer(held.length > 1 ? held.shift() : held[0]));

describe('a service that never uses a version twice', () => {
  it('is one that says exactly so', async () => {
    expect((await serviceWith({ pagedChanges: true, versionsNeverReused: true }).config()).versionsNeverReused).toBe(true);
    for (const older of [undefined, null, {}, { pagedChanges: true }, { versionsNeverReused: false }, { versionsNeverReused: 'true' }, { versionsNeverReused: 1 }]) {
      expect(await serviceWith(older).config()).not.toHaveProperty('versionsNeverReused');
    }
  });

  it('is noticed when the service changed, either way, since the config was first read', async () => {
    const service = serviceWith({}, { versionsNeverReused: true }, {});
    expect((await service.config()).versionsNeverReused).toBeUndefined();
    expect((await service.config(true)).versionsNeverReused).toBe(true);
    expect((await service.config(true)).versionsNeverReused).toBeUndefined();
  });
});
