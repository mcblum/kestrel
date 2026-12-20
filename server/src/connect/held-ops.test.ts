import { describe, expect, it, vi } from 'vitest';
import { HeldFunnel } from '@kestrel/held';
import { registerListOps, type ListReader } from './held-ops.ts';

function funnel(reader: ListReader | null) {
  const held = new HeldFunnel({ port: () => null });
  held.holdersOf('computer', async () => ({ here: true }));
  registerListOps(held, () => reader);
  return held;
}

describe('pullRequests.read through the funnel', () => {
  it('reads this computer’s pull requests for the device that asked, so they are pushed to it again as they change', async () => {
    const reader = vi.fn<ListReader>(async () => ({ pullRequests: {} }));
    expect(await funnel(reader).receive('pullRequests.read', {}, 'laptop')).toEqual({ pullRequests: {} });
    expect(reader).toHaveBeenCalledWith('laptop', 'pull-requests');
  });

  it('refuses with a reason before Kestrel Connect runs, and when no device asked', async () => {
    await expect(funnel(null).receive('pullRequests.read', {}, 'laptop')).rejects.toThrow(/Kestrel Connect is not running/);
    const reader = vi.fn<ListReader>(async () => ({}));
    await expect(funnel(reader).perform('pullRequests.read', {}, { at: 'me' })).rejects.toThrow(/reads its own pull requests/);
    expect(reader).not.toHaveBeenCalled();
  });
});
