// The account's notification channels over HTTP (notify-channels/service.ts), for Settings → Notifications. Not behind
// the Factories switch: the channels are the account's, and only a workflow's notify step is a factory's.
//
//   GET    /api/notify-channels            the rows (Kestrel's first) and this computer's Kestrel test notices
//   PUT    /api/notify-channels/:name      { channel, value? }: saved; a typed value goes into Vault first
//   DELETE /api/notify-channels/:name      → { view, removed }: removed (its Vault secret kept, so Undo can save it again)
//   POST   /api/notify-channels/test       { name } | { channel, value?, original? } → { result, view }
import type { ChannelsService } from './service.ts';

type Answer = { status: number; body: unknown } | null;

export async function channelsRoute(parts: readonly string[], method: string, body: () => Promise<Record<string, unknown>>, service: ChannelsService): Promise<Answer> {
  if (parts[1] !== 'notify-channels') return null;
  if (parts.length === 2 && method === 'GET') return { status: 200, body: await service.view() };
  if (parts.length === 3 && parts[2] === 'test' && method === 'POST') return { status: 200, body: await service.test(await body()) };
  if (parts.length === 3 && method === 'PUT') return { status: 200, body: await service.save(decodeURIComponent(parts[2]!), await body()) };
  if (parts.length === 3 && method === 'DELETE') return { status: 200, body: await service.remove(decodeURIComponent(parts[2]!)) };
  return null;
}
