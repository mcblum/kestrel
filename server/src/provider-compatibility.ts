import type { CompatibilityFeed, CompatibilityResult } from './shared/cli-updates.ts';

const releaseVersion = /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/;
const providerVersion = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;

function validResult(row: CompatibilityResult) {
  return row && ['claude', 'codex', 'opencode'].includes(row.provider)
    && typeof row.version === 'string' && providerVersion.test(row.version)
    && ['passed', 'issue'].includes(row.status) && typeof row.detail === 'string'
    && row.detail.length <= 300 && typeof row.testedAt === 'string' && Number.isFinite(Date.parse(row.testedAt));
}

export function parseCompatibility(raw: unknown, release: string, platform: string): CompatibilityFeed {
  const feed = raw as CompatibilityFeed;
  if (feed?.schema !== 1 || feed.release !== release || feed.platform !== platform
    || !Array.isArray(feed.results) || !feed.results.every(validResult)) throw Error('Invalid compatibility feed');
  return feed;
}

export async function readCompatibility(release: string, platform: string, base: string, request = fetch) {
  if (!releaseVersion.test(release)) throw Error('Unknown release');
  const url = new URL(`compatibility/${release}/${platform}.json`, base.replace(/\/?$/, '/'));
  const response = await request(url, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
  if (response.status === 404) return undefined;
  if (!response.ok) throw Error('Compatibility feed unavailable');
  return parseCompatibility(await response.json(), release, platform);
}
