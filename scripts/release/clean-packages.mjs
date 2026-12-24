#!/usr/bin/env node
// Deletes published versions nothing needs any more from the releases project's package registry, by the rule in
// package-retention.mjs (RELEASING.md, "Old versions"). It never touches a tag, a release, a feed or any source.
//
//   node scripts/release/clean-packages.mjs                    list what would go and why; deletes nothing, needs no token
//   node scripts/release/clean-packages.mjs --delete           delete it, unless it is more than a set share at once
//   node scripts/release/clean-packages.mjs --delete --only F  delete only the versions listed in F (one a line, # starts
//                                                              a comment), however many: a list somebody approved
//
// Environment: KESTREL_GITLAB_TOKEN (api scope, Maintainer on the releases project; sent with deletions only),
// GITLAB_HOST, KESTREL_RELEASES_PROJECT, as publish.sh has them.
//
// Exit 0 done, 1 refused or failed. It refuses when a feed, an install script or the latest release cannot be read or
// names files that are not there, and stops when any of them changes while it works.
import { readFileSync } from 'node:fs';
import { onlyApproved, isReference, Refused, REQUIRED_REFERENCES, retentionPlan, tooMuchAtOnce } from './package-retention.mjs';

const REQUEST_TIMEOUT_MS = 60_000;
const PARALLEL_READS = 6;
const PACKAGE = 'kestrel';

/** The releases project over GitLab's API. Reads carry no token: the project is public. */
export function releasesProject({ host, project, token, fetch = globalThis.fetch }) {
  const base = `https://${host}/api/v4/projects/${encodeURIComponent(project)}`;
  const get = async (path) => {
    let res;
    try {
      res = await fetch(base + path, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), cache: 'no-store' });
    } catch (error) {
      throw new Refused(`could not read ${path || project}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!res.ok) throw new Refused(`could not read ${path || project}: HTTP ${res.status}`);
    return res;
  };
  const list = async (path) => {
    const items = [];
    for (let page = '1'; page;) {
      const res = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      const body = await res.json();
      if (!Array.isArray(body)) throw new Refused(`could not read ${path}: not a list`);
      items.push(...body);
      page = res.headers.get('x-next-page') ?? '';
    }
    return items;
  };
  return {
    /** Every published version, with its files. */
    async packages() {
      const found = (await list('/packages?package_type=generic&order_by=created_at&sort=asc'))
        .filter((p) => p.name === PACKAGE && p.package_type === 'generic' && p.status === 'default');
      const packages = [];
      for (let i = 0; i < found.length; i += PARALLEL_READS) {
        packages.push(...await Promise.all(found.slice(i, i + PARALLEL_READS).map(async (p) => {
          const files = await list(`/packages/${p.id}/package_files`);
          return { id: p.id, version: p.version, created: p.created_at, files: files.map((f) => f.file_name), size: files.reduce((n, f) => n + f.size, 0) };
        })));
      }
      return packages;
    },
    /** What refers to a version: the feeds and install scripts on main, and the latest release. */
    async referrers() {
      const names = (await list('/repository/tree?ref=main')).filter((f) => f.type === 'blob' && isReference(f.name)).map((f) => f.name);
      const [release, ...texts] = await Promise.all([
        get('/releases/permalink/latest').then((r) => r.json()),
        ...[...new Set([...REQUIRED_REFERENCES, ...names])].toSorted().map(async (name) => (
          { name, text: await (await get(`/repository/files/${encodeURIComponent(name)}/raw?ref=main`)).text() })),
      ]);
      return { references: texts, latestRelease: { tag: String(release.tag_name), urls: (release.assets?.links ?? []).map((l) => l.url) } };
    },
    /** The one write there is. */
    async deletePackage(id) {
      if (!Number.isSafeInteger(id)) throw new Error(`${id} is not a package id`);
      const res = await fetch(`${base}/packages/${id}`, {
        method: 'DELETE', headers: { 'PRIVATE-TOKEN': token }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      // 404: an earlier run deleted it and its answer was lost.
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
    },
  };
}

const gb = (packages) => `${(packages.reduce((n, p) => n + p.size, 0) / 1e9).toFixed(1)} GB`;

export async function clean({ registry, remove = false, approved = null, log = console.log }) {
  // The referrers are read first: a version published in between is then newer than its feed, and stays.
  const before = await registry.referrers();
  const whole = retentionPlan({ packages: await registry.packages(), ...before });
  const plan = approved ? onlyApproved(whole, approved) : whole;
  for (const [title, packages] of [['Keep', plan.keep], ['Delete', plan.remove]]) {
    log(`${title}: ${packages.length} versions, ${gb(packages)}`);
    for (const p of packages) log(`  ${p.version.padEnd(16)} ${gb([p]).padStart(7)}  ${String(p.created ?? '').slice(0, 10)}  ${p.reason}`);
  }
  const limit = approved ? null : tooMuchAtOnce(plan);
  if (!remove) {
    if (limit) log(`With --delete this would be refused: ${limit}. An approved list (--only) is not held to that.`);
    log('Dry run: nothing was deleted.');
    return { plan, deleted: [] };
  }
  if (limit) throw new Refused(`${limit}. Have the list above approved and pass it with --only`);

  const deleted = [];
  for (const p of plan.remove) {
    const soFar = `${deleted.length} of ${plan.remove.length} deleted`;
    const now = await registry.referrers().catch((error) => { throw new Refused(`${error.message} (${soFar})`); });
    if (JSON.stringify(now) !== JSON.stringify(before)) throw new Refused(`something was published while this ran (${soFar}); run it again`);
    try {
      await registry.deletePackage(p.id);
    } catch (error) {
      throw new Error(`deleting ${p.version} failed: ${error instanceof Error ? error.message : String(error)} (${soFar})`);
    }
    deleted.push(p.version);
    log(`Deleted ${p.version}`);
  }
  log(`Deleted ${deleted.length} versions, ${gb(plan.remove)}. GitLab frees the disk in the background.`);
  return { plan, deleted };
}

/** The versions in an approved list. */
export function approvedVersions(text) {
  const versions = text.split('\n').map((line) => line.replace(/#.*/, '').trim()).filter(Boolean);
  if (!versions.length) throw new Refused('the approved list is empty');
  return versions;
}

async function main(args) {
  let remove = false;
  let approved = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--delete') remove = true;
    else if (args[i] === '--only' && args[i + 1]) approved = approvedVersions(readFileSync(args[++i], 'utf8'));
    else throw new Error(`unknown option ${args[i]}`);
  }
  const token = process.env.KESTREL_GITLAB_TOKEN ?? '';
  if (remove && !token) throw new Refused('KESTREL_GITLAB_TOKEN is not set');
  const registry = releasesProject({
    host: process.env.GITLAB_HOST || 'starfish.nationalmachine.io',
    project: process.env.KESTREL_RELEASES_PROJECT || 'kestrel/releases',
    token,
  });
  await clean({ registry, remove, approved });
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`!! clean-packages: ${error instanceof Refused ? `refused, ${error.message}` : error.message}`);
    process.exit(1);
  });
}
