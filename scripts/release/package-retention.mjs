// Which published versions the package registry keeps (RELEASING.md, "Old versions"). Pure: it is given what is in the
// registry and what refers to it, and says keep or delete with a reason for each. clean-packages.mjs reads and deletes.
//
// Kept, whatever its age:
//   - every version an update feed, an install script or the latest GitLab Release names
//   - a version newer than its channel's feeds: a publication under way, or one that stopped and can be resumed
//   - on each channel, the newest few versions that have files for each platform, so a version published for one
//     platform alone never takes the place of the last one another platform can go back to
//   - the last patch of the newest few minor versions
//   - anything whose name is not a Kestrel version
import { channelOf, compareVersions, isVersion, newest, parseVersion, versionInFeed } from '../../app/release-channel.mjs';

export const RETENTION = Object.freeze({
  /** Newest versions kept per platform, by channel. */
  newest: Object.freeze({ beta: 3, stable: 5 }),
  /** How many of the newest minor versions keep their last patch. */
  minors: 3,
  /** The most one unattended run may delete, as a share of the versions and of the bytes. */
  maxShare: 0.25,
});

/** What must be readable on the releases project before anything is judged: every feed and install script it serves. */
export const REQUIRED_REFERENCES = Object.freeze([
  'latest-mac.yml', 'latest.yml', 'latest-linux.yml', 'beta-mac.yml', 'beta.yml', 'beta-linux.yml', 'install.sh', 'install-beta.sh',
]);
/** A file at the root of the releases project that names versions, including a feed added after this was written. */
export const isReference = (name) => /^(?:latest|beta)[\w-]*\.yml$/.test(name) || /^install[\w-]*\.sh$/.test(name);

/** Nothing may be deleted, and why. */
export class Refused extends Error {}

const PLATFORMS = [
  ['macOS', /-mac\.zip$/],
  ['Windows', /\.exe$/],
  ['Linux AppImage', /\.AppImage$/],
  ['Linux deb', /\.deb$/],
  ['worker x64', /^kestrel-node-linux-x64\.tar\.gz$/],
  ['worker arm64', /^kestrel-node-linux-arm64\.tar\.gz$/],
];
/** The platforms a version was published for, from its file names. */
export const platformsOf = (files) => PLATFORMS.filter(([, shape]) => files.some((f) => shape.test(f))).map(([name]) => name);

/** The version and file a package registry address names; null for any other address. */
export function packageAddress(url) {
  const found = /\/packages\/generic\/kestrel\/([^/?#]+)\/([^/?#]+)$/.exec(url);
  return found ? { version: found[1], file: found[2] } : null;
}

/**
 * What a feed or an install script names.
 * @returns {{ version: string, files: Array<{ version: string, file: string }> }}
 */
export function readReference(name, text) {
  if (name.endsWith('.sh')) {
    const version = /^KESTREL_LATEST=(\S+)$/m.exec(text)?.[1];
    if (!isVersion(version)) throw new Refused(`${name} does not name a version`);
    return { version, files: ['x64', 'arm64'].map((arch) => ({ version, file: `kestrel-node-linux-${arch}.tar.gz` })) };
  }
  const version = versionInFeed(text);
  if (version === null) throw new Refused(`${name} is not a feed this can read: it says no version`);
  const urls = [...text.matchAll(/^\s*(?:-\s+)?(?:url|path):\s*(\S+)\s*$/gm)].map((m) => m[1].replace(/^(['"])(.*)\1$/, '$2'));
  if (!urls.length) throw new Refused(`${name} names no file`);
  const files = urls.map((url) => {
    const address = packageAddress(url);
    if (!address) throw new Refused(`${name} names a file outside the package registry: ${url}`);
    return address;
  });
  return { version, files };
}

const minorOf = (version) => { const { major, minor } = parseVersion(version); return `${major}.${minor}`; };
const sum = (packages) => packages.reduce((total, p) => total + p.size, 0);

/**
 * @param {{
 *   packages: Array<{ id: number, version: string, files: string[], size: number }>,
 *   references: Array<{ name: string, text: string }>,  feeds and install scripts, as served
 *   latestRelease: { tag: string, urls: string[] },     what the permanent download links resolve to
 *   rule?: typeof RETENTION,
 * }} input
 * @returns {{ keep: Array<object>, remove: Array<object> }} each package with `reason`, newest version first
 */
export function retentionPlan({ packages, references, latestRelease, rule = RETENTION }) {
  const missing = REQUIRED_REFERENCES.filter((name) => !references.some((r) => r.name === name));
  if (missing.length) throw new Refused(`could not read ${missing.join(', ')}`);

  const byVersion = new Map(packages.map((p) => [p.version, p]));
  if (byVersion.size !== packages.length) throw new Refused('the registry lists a version twice');
  const reasons = new Map();
  const keep = (version, reason) => reasons.set(version, [...(reasons.get(version) ?? []), reason]);

  // A reference to something that is not there means this does not understand what it is looking at.
  const served = { beta: [], stable: [] };
  for (const { name, text } of references) {
    const { version, files } = readReference(name, text);
    // A worker script names a version published for at least one architecture; a feed needs every file it lists.
    const has = ({ version: v, file }) => byVersion.get(v)?.files.includes(file) ?? false;
    if (!(name.endsWith('.sh') ? files.some(has) : files.every(has))) throw new Refused(`${name} serves ${version}, whose files are not all in the registry`);
    for (const v of new Set([version, ...files.map((f) => f.version)])) keep(v, `served by ${name}`);
    served[channelOf(version)].push(version);
  }
  const released = latestRelease.tag.replace(/^v/, '');
  if (!isVersion(released)) throw new Refused(`the latest release is tagged ${latestRelease.tag}, which is not a version`);
  const linked = latestRelease.urls.map((u) => packageAddress(u)).filter((a) => a !== null);
  for (const v of new Set([released, ...linked.map((a) => a.version)])) {
    if (!byVersion.has(v)) throw new Refused(`the latest release links to ${v}, which is not in the registry`);
    keep(v, 'the latest GitLab Release');
  }
  const absent = linked.find((a) => !byVersion.get(a.version).files.includes(a.file));
  if (absent) throw new Refused(`the latest release links to ${absent.file} of ${absent.version}, which is not in the registry`);

  const known = packages.filter((p) => isVersion(p.version)).toSorted((a, b) => compareVersions(b.version, a.version));
  for (const p of packages) if (!isVersion(p.version)) keep(p.version, 'not a Kestrel version, left alone');
  for (const channel of ['stable', 'beta']) {
    const own = known.filter((p) => channelOf(p.version) === channel);
    const live = newest(...served[channel]);
    for (const p of own) if (live !== null && compareVersions(p.version, live) > 0) keep(p.version, `newer than the ${channel} feeds`);
    for (const [platform] of PLATFORMS) {
      for (const p of own.filter((x) => platformsOf(x.files).includes(platform)).slice(0, rule.newest[channel])) {
        const reason = `one of the newest ${rule.newest[channel]} ${channel} versions`;
        if (!reasons.get(p.version)?.includes(reason)) keep(p.version, reason);
      }
    }
  }
  const stable = known.filter((p) => channelOf(p.version) === 'stable');
  for (const minor of [...new Set(stable.map((p) => minorOf(p.version)))].slice(0, rule.minors)) {
    keep(stable.find((p) => minorOf(p.version) === minor).version, `the last ${minor} release`);
  }

  const others = packages.filter((p) => !isVersion(p.version));
  const superseded = (p) => `superseded ${channelOf(p.version)}: no feed, download link or rollback needs it`;
  return {
    keep: [...known, ...others].filter((p) => reasons.has(p.version)).map((p) => ({ ...p, reason: reasons.get(p.version).join('; ') })),
    remove: known.filter((p) => !reasons.has(p.version)).map((p) => ({ ...p, reason: superseded(p) })),
  };
}

/** Why an unattended run may not delete this much at once; null when it may. */
export function tooMuchAtOnce({ keep, remove }, rule = RETENTION) {
  const count = remove.length / (keep.length + remove.length || 1);
  const bytes = sum(remove) / (sum(keep) + sum(remove) || 1);
  if (Math.max(count, bytes) <= rule.maxShare) return null;
  const percent = (share) => `${Math.round(share * 100)}%`;
  return `it would delete ${percent(count)} of the versions and ${percent(bytes)} of the bytes; the most at once is ${percent(rule.maxShare)}`;
}

/**
 * The part of the plan an approved list names. A listed version already gone is passed over; one the rule keeps
 * refuses the run, because the list was then approved for a different state than this one.
 */
export function onlyApproved(plan, approved) {
  const kept = plan.keep.filter((p) => approved.includes(p.version));
  if (kept.length) throw new Refused(`the approved list names ${kept.map((p) => `${p.version} (${p.reason})`).join(', ')}, which must stay`);
  const remove = plan.remove.filter((p) => approved.includes(p.version));
  const waiting = plan.remove.filter((p) => !approved.includes(p.version)).map((p) => ({ ...p, reason: 'not on the approved list' }));
  return { keep: [...plan.keep, ...waiting], remove };
}
