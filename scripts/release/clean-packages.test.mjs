// The rule for which published versions stay, what makes it refuse, and the clean-up run end to end against a GitLab
// that answers from memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvedVersions, clean, releasesProject } from './clean-packages.mjs';
import { onlyApproved, packageAddress, platformsOf, readReference, Refused, RETENTION, retentionPlan, tooMuchAtOnce } from './package-retention.mjs';

const HOST = 'gitlab.example';
const PROJECT = 'app/releases';
const SECRET = 'not-a-real-token';
const address = (version, file) => `https://${HOST}/api/v4/projects/7/packages/generic/kestrel/${version}/${file}`;
const macFiles = (v) => [`Kestrel-${v}-arm64-mac.zip`, `Kestrel-${v}-arm64-mac.zip.blockmap`, `Kestrel-${v}-arm64.dmg`];
const allFiles = (v) => [...macFiles(v), `Kestrel-Setup-${v}-x64.exe`, `Kestrel-Setup-${v}-x64.exe.blockmap`, `Kestrel-${v}-x86_64.AppImage`,
  `Kestrel-${v}-amd64.deb`, ...['x64', 'arm64'].flatMap((a) => [`kestrel-node-linux-${a}.tar.gz`, `kestrel-node-linux-${a}.tar.gz.sha256`])];
const pkg = (version, files = allFiles(version), id = 0) => ({ version, files, id, size: 1000 });
const registryOf = (...versions) => versions.map((v, i) => ({ ...(typeof v === 'string' ? pkg(v) : v), id: i + 1 }));

const feed = (v, ...files) => `version: ${v}\nfiles:\n${files.map((f) => `  - url: ${address(v, f)}\n    size: 1\n`).join('')}path: ${address(v, files[0])}\nreleaseDate: '2026-01-01T00:00:00.000Z'\n`;
const channelFiles = (name, v) => ({
  [`${name}-mac.yml`]: feed(v, macFiles(v)[0], macFiles(v)[2]),
  [`${name}.yml`]: feed(v, `Kestrel-Setup-${v}-x64.exe`),
  [`${name}-linux.yml`]: feed(v, `Kestrel-${v}-x86_64.AppImage`),
  [name === 'latest' ? 'install.sh' : 'install-beta.sh']: `#!/bin/sh\nKESTREL_LATEST=${v}\nKESTREL_CHANNEL=x\n`,
});
const main = (stable, beta) => ({ ...channelFiles('latest', stable), ...channelFiles('beta', beta) });
const referencesOf = (files) => Object.entries(files).map(([name, text]) => ({ name, text }));
const released = (v) => ({ tag: `v${v}`, urls: [address(v, macFiles(v)[2])] });
const plan = (packages, files, latest) => retentionPlan({ packages, references: referencesOf(files), latestRelease: released(latest) });
const versions = (list) => list.map((p) => p.version);

const STABLE = ['0.0.9', '0.1.0', '0.2.0', '0.2.1', '0.3.0', '0.3.1', '0.4.0', '0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5'];
const BETA = ['0.4.0-beta.1', '0.5.0-beta.1', '0.5.0-beta.2', '0.5.0-beta.3', '0.5.0-beta.9', '0.5.0-beta.10'];

// ---- the rule --------------------------------------------------------------------------------------------------------

test('it keeps the newest of each channel and the last patch of the newest minors, and says why the rest goes', () => {
  const { keep, remove } = plan(registryOf(...STABLE, ...BETA), main('0.4.5', '0.5.0-beta.10'), '0.4.5');
  assert.deepEqual(versions(keep), ['0.5.0-beta.10', '0.5.0-beta.9', '0.5.0-beta.3', '0.4.5', '0.4.4', '0.4.3', '0.4.2', '0.4.1', '0.3.1', '0.2.1']);
  assert.deepEqual(versions(remove), ['0.5.0-beta.2', '0.5.0-beta.1', '0.4.0', '0.4.0-beta.1', '0.3.0', '0.2.0', '0.1.0', '0.0.9']);
  assert.match(keep.find((p) => p.version === '0.3.1').reason, /the last 0\.3 release/);
  assert.match(remove[0].reason, /superseded beta/);
});

test('every version any feed or install script serves stays, however old', () => {
  for (const [name, own] of [['latest.yml', '0.0.9'], ['latest-linux.yml', '0.1.0'], ['install.sh', '0.2.0'], ['beta.yml', '0.4.0-beta.1'], ['install-beta.sh', '0.5.0-beta.1']]) {
    const files = { ...main('0.4.5', '0.5.0-beta.10') };
    files[name] = channelFiles(name.includes('beta') ? 'beta' : 'latest', own)[name];
    assert.match(plan(registryOf(...STABLE, ...BETA), files, '0.4.5').keep.find((p) => p.version === own)?.reason ?? '', new RegExp(`served by ${name}`), name);
  }
});

test('a feed added later is read too, and the version the permanent download links resolve to stays', () => {
  const files = { ...main('0.4.5', '0.5.0-beta.10'), 'latest-linux-arm64.yml': feed('0.1.0', 'Kestrel-0.1.0-x86_64.AppImage') };
  assert.ok(versions(plan(registryOf(...STABLE, ...BETA), files, '0.2.0').keep).includes('0.1.0'));
  assert.ok(versions(plan(registryOf(...STABLE, ...BETA), files, '0.2.0').keep).includes('0.2.0'));
});

test('a version newer than its channel\'s feeds stays: its publication is under way or can be resumed', () => {
  const later = ['0.4.6', '0.4.7', '0.4.8', '0.4.9', '0.4.10', '0.4.11', '0.4.12'].map((v) => pkg(v, macFiles(v)));
  const { keep } = plan(registryOf(...STABLE, ...BETA, ...later), main('0.4.5', '0.5.0-beta.10'), '0.4.5');
  assert.match(keep.find((p) => p.version === '0.4.6').reason, /newer than the stable feeds/);
});

test('versions published for the Mac alone do not push out the ones other platforms can go back to', () => {
  const macOnly = ['0.5.0-beta.11', '0.5.0-beta.12', '0.5.0-beta.13'].map((v) => pkg(v, macFiles(v)));
  const files = { ...main('0.4.5', '0.5.0-beta.10'), 'beta-mac.yml': channelFiles('beta', '0.5.0-beta.13')['beta-mac.yml'] };
  const kept = versions(plan(registryOf(...STABLE, ...BETA, ...macOnly), files, '0.4.5').keep);
  for (const v of ['0.5.0-beta.13', '0.5.0-beta.12', '0.5.0-beta.11', '0.5.0-beta.10', '0.5.0-beta.9', '0.5.0-beta.3']) assert.ok(kept.includes(v), v);
  assert.ok(!kept.includes('0.5.0-beta.2'));
});

test('a package whose version is not a Kestrel version is left alone', () => {
  const { keep } = plan(registryOf(...STABLE, ...BETA, pkg('nightly', ['x'])), main('0.4.5', '0.5.0-beta.10'), '0.4.5');
  assert.match(keep.at(-1).reason, /left alone/);
});

test('publishing one version after another settles at a bounded number, one going for each that comes', () => {
  let packages = registryOf('0.5.0');
  for (let n = 1; n <= 40; n++) {
    packages = [...packages, pkg(`0.5.${n}`), pkg(`0.6.0-beta.${n}`)];
    const next = retentionPlan({ packages: packages.map((p, i) => ({ ...p, id: i })), references: referencesOf(main(`0.5.${n}`, `0.6.0-beta.${n}`)), latestRelease: released(`0.5.${n}`) });
    assert.equal(tooMuchAtOnce(next), null, `after ${n}`);
    packages = next.keep;
  }
  assert.equal(packages.length, RETENTION.newest.stable + RETENTION.newest.beta);
});

test('platforms are read from the names the build scripts give', () => {
  assert.deepEqual(platformsOf(allFiles('1.2.3')), ['macOS', 'Windows', 'Linux AppImage', 'Linux deb', 'worker x64', 'worker arm64']);
  assert.deepEqual(platformsOf(['a.exe.blockmap', 'kestrel-node-linux-x64.tar.gz.sha256']), []);
  assert.deepEqual(packageAddress(address('1.2.3', 'a.zip')), { version: '1.2.3', file: 'a.zip' });
  assert.equal(packageAddress('https://elsewhere.example/a.zip'), null);
});

// ---- refusals --------------------------------------------------------------------------------------------------------

test('it refuses when a feed is missing, is not a feed, or names something not in the registry', () => {
  const packages = registryOf(...STABLE, ...BETA);
  const good = main('0.4.5', '0.5.0-beta.10');
  for (const name of Object.keys(good)) {
    const { [name]: _, ...rest } = good;
    assert.throws(() => plan(packages, rest, '0.4.5'), (e) => e instanceof Refused && e.message.includes(name), `${name} missing`);
    for (const text of ['', '<html>Sign in</html>']) assert.throws(() => plan(packages, { ...good, [name]: text }, '0.4.5'), Refused, `${name}: ${text}`);
  }
  const withFeed = (text) => () => plan(packages, { ...good, 'latest-mac.yml': text }, '0.4.5');
  assert.throws(withFeed('version: 0.4.5\n'), /names no file/);
  assert.throws(withFeed('version: 0.4.5\npath: Kestrel.zip\n'), /outside the package registry/);
  assert.throws(withFeed(feed('0.4.99', macFiles('0.4.99')[0])), /not all in the registry/);
  assert.throws(withFeed(feed('0.4.5', macFiles('0.4.5')[0], 'gone.dmg')), /not all in the registry/);
  assert.throws(() => plan(packages, good, '0.4.99'), /latest release links to 0\.4\.99/);
  assert.throws(() => retentionPlan({ packages, references: referencesOf(good), latestRelease: { tag: 'newest', urls: [] } }), /not a version/);
  assert.throws(() => plan([...packages, { ...pkg('0.4.5'), id: 99 }], good, '0.4.5'), /twice/);
});

test('a quoted address in a feed is read as the updater reads it', () => {
  assert.equal(readReference('latest.yml', `version: '1.2.3'\npath: '${address('1.2.3', 'a.exe')}'\n`).files[0].file, 'a.exe');
});

test('more than a quarter at once is refused, by versions or by bytes', () => {
  const of = (n, size = 1) => Array.from({ length: n }, () => ({ size }));
  assert.equal(tooMuchAtOnce({ keep: of(9), remove: of(3) }), null);
  assert.match(tooMuchAtOnce({ keep: of(8), remove: of(3) }), /27% of the versions/);
  assert.match(tooMuchAtOnce({ keep: of(9), remove: of(1, 9) }), /50% of the bytes/);
  assert.equal(tooMuchAtOnce({ keep: [], remove: [] }), null);
});

test('an approved list limits what goes, and refuses one that names a version the rule keeps', () => {
  const whole = plan(registryOf(...STABLE, ...BETA), main('0.4.5', '0.5.0-beta.10'), '0.4.5');
  const part = onlyApproved(whole, ['0.1.0', '0.0.1']);
  assert.deepEqual(versions(part.remove), ['0.1.0']);
  assert.equal(part.keep.length + part.remove.length, STABLE.length + BETA.length);
  assert.throws(() => onlyApproved(whole, ['0.1.0', '0.4.4']), /0\.4\.4 .*must stay/);
  assert.deepEqual(approvedVersions('# approved\n0.1.0  # old\n\n0.2.0\n'), ['0.1.0', '0.2.0']);
  assert.throws(() => approvedVersions('# nothing\n'), /empty/);
});

// ---- the run ---------------------------------------------------------------------------------------------------------

/** GitLab from memory: two packages a page, so paging is exercised. `on` may answer a request instead. */
function gitlab({ packages, files, latest, on = () => undefined }) {
  const requests = [];
  const state = { packages: [...packages], files: { ...files }, requests };
  const json = (body, headers) => new Response(JSON.stringify(body), { headers });
  state.fetch = async (url, init = {}) => {
    const { host, pathname, searchParams } = new URL(url);
    const method = init.method ?? 'GET';
    requests.push({ method, pathname, token: init.headers?.['PRIVATE-TOKEN'] });
    assert.equal(host, HOST);
    const root = `/api/v4/projects/${encodeURIComponent(PROJECT)}`;
    assert.ok(pathname.startsWith(root));
    const path = pathname.slice(root.length);
    const special = on({ method, path, state, requests });
    if (special) return special;
    if (method === 'DELETE') {
      state.packages = state.packages.filter((p) => `/packages/${p.id}` !== path);
      return new Response(null, { status: 204 });
    }
    if (path === '/packages') {
      const page = Number(searchParams.get('page'));
      const all = state.packages.map((p) => ({ id: p.id, name: p.name ?? 'kestrel', version: p.version, package_type: 'generic', status: p.status ?? 'default', created_at: '2026-01-01T00:00:00Z' }));
      return json(all.slice(page * 2 - 2, page * 2), page * 2 < all.length ? { 'x-next-page': String(page + 1) } : { 'x-next-page': '' });
    }
    const id = /^\/packages\/(\d+)\/package_files$/.exec(path)?.[1];
    if (id) return json(state.packages.find((p) => p.id === Number(id)).files.map((file_name) => ({ file_name, size: 100 })));
    if (path === '/repository/tree') return json([...Object.keys(state.files), 'README.md'].map((name) => ({ name, type: 'blob' })));
    if (path === '/releases/permalink/latest') return json({ tag_name: `v${latest}`, assets: { links: released(latest).urls.map((u) => ({ url: u })) } });
    const file = /^\/repository\/files\/([^/]+)\/raw$/.exec(path)?.[1];
    return file && state.files[file] !== undefined ? new Response(state.files[file]) : new Response('', { status: 404 });
  };
  state.registry = releasesProject({ host: HOST, project: PROJECT, token: SECRET, fetch: state.fetch });
  state.deletes = () => requests.filter((r) => r.method !== 'GET');
  return state;
}
// Eight versions, two of which go: within the share one run may delete.
const settled = (extra = {}) => gitlab({
  packages: registryOf('0.4.0', '0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5', '0.5.0-beta.1', '0.5.0-beta.2', '0.5.0-beta.3', '0.5.0-beta.4'),
  files: main('0.4.5', '0.5.0-beta.4'), latest: '0.4.5', ...extra,
});
const quiet = () => {};

test('by default it lists what would go and why, and deletes nothing', async () => {
  const server = settled();
  const lines = [];
  const { plan: made, deleted } = await clean({ registry: server.registry, log: (l) => lines.push(l) });
  assert.deepEqual(versions(made.remove), ['0.5.0-beta.1', '0.4.0']);
  assert.deepEqual(deleted, []);
  assert.deepEqual(server.deletes(), []);
  assert.ok(server.requests.every((r) => r.token === undefined), 'reading sends no token');
  assert.match(lines.join('\n'), /0\.4\.0 .*superseded stable[\s\S]*nothing was deleted/);
});

test('it deletes those packages, by their address in the releases project, and nothing else', async () => {
  const server = settled();
  const { deleted } = await clean({ registry: server.registry, remove: true, log: quiet });
  assert.deepEqual(deleted, ['0.5.0-beta.1', '0.4.0']);
  assert.deepEqual(server.deletes(), [7, 1].map((id) => ({ method: 'DELETE', pathname: `/api/v4/projects/${encodeURIComponent(PROJECT)}/packages/${id}`, token: SECRET })));
  const again = await clean({ registry: server.registry, remove: true, log: quiet });
  assert.deepEqual(again.deleted, [], 'a second run finds nothing to do');
});

test('packages of another name, or still being processed, are not looked at', async () => {
  const server = settled();
  server.packages.push({ ...pkg('0.0.1'), id: 50, name: 'other' }, { ...pkg('0.0.2'), id: 51, status: 'processing' });
  const { plan: made } = await clean({ registry: server.registry, log: quiet });
  assert.ok(![...made.keep, ...made.remove].some((p) => p.id >= 50));
});

test('nothing is deleted when anything it must read does not answer', async () => {
  for (const [what, match] of [['a feed', /files\/beta\.yml/], ['the packages', /^\/packages$/], ['a package\'s files', /package_files/], ['the latest release', /permalink/], ['the tree', /tree/]]) {
    for (const answer of [() => new Response('', { status: 503 }), () => { throw new TypeError('fetch failed'); }]) {
      const server = settled({ on: ({ path }) => (match.test(path) ? answer() : undefined) });
      await assert.rejects(clean({ registry: server.registry, remove: true, log: quiet }), Refused, what);
      assert.deepEqual(server.deletes(), [], what);
    }
  }
});

test('nothing is deleted when it would be too much at once, unless the list was approved', async () => {
  const many = () => gitlab({ packages: registryOf(...STABLE, ...BETA), files: main('0.4.5', '0.5.0-beta.10'), latest: '0.4.5' });
  const refused = many();
  await assert.rejects(clean({ registry: refused.registry, remove: true, log: quiet }), /at once is 25%/);
  assert.deepEqual(refused.deletes(), []);
  const approved = many();
  const list = ['0.5.0-beta.2', '0.5.0-beta.1', '0.4.0', '0.4.0-beta.1', '0.3.0', '0.2.0', '0.1.0'];
  assert.deepEqual((await clean({ registry: approved.registry, remove: true, approved: list, log: quiet })).deleted, list);
  assert.ok(approved.packages.some((p) => p.version === '0.0.9'), 'what the list leaves out stays');
});

test('a feed that changes while it works stops it before the next deletion', async () => {
  const server = settled({
    on: ({ method, state }) => { if (method === 'DELETE') state.files['latest.yml'] = `${state.files['latest.yml']}# republished\n`; },
  });
  await assert.rejects(clean({ registry: server.registry, remove: true, log: quiet }), /published while this ran \(1 of 2 deleted\)/);
  assert.equal(server.deletes().length, 1);
});

test('a latest release that links to a file its version does not have stops the run before anything is deleted', async () => {
  const links = (...files) => ({ on: ({ path }) => (path === '/releases/permalink/latest'
    ? new Response(JSON.stringify({ tag_name: 'v0.4.5', assets: { links: files.map((f) => ({ url: f })) } })) : undefined) });
  const broken = settled(links(address('0.4.5', macFiles('0.4.5')[2]), address('0.4.5', 'missing.dmg')));
  await assert.rejects(clean({ registry: broken.registry, remove: true, log: quiet }), (e) => e instanceof Refused && /missing\.dmg of 0\.4\.5/.test(e.message));
  assert.deepEqual(broken.deletes(), []);
  // A link to somewhere else, such as the notes, says nothing about the registry.
  const elsewhere = settled(links(address('0.4.5', macFiles('0.4.5')[2]), 'https://docs.example/notes'));
  assert.equal((await clean({ registry: elsewhere.registry, remove: true, log: quiet })).deleted.length, 2);
});

test('a deletion GitLab refuses stops the run and says how far it got; one already gone does not', async () => {
  const forbidden = settled({ on: ({ method }) => (method === 'DELETE' ? new Response('', { status: 403 }) : undefined) });
  await assert.rejects(clean({ registry: forbidden.registry, remove: true, log: quiet }), /0\.5\.0-beta\.1 failed: HTTP 403 \(0 of 2 deleted\)/);
  assert.equal(forbidden.deletes().length, 1);
  const gone = settled({ on: ({ method }) => (method === 'DELETE' ? new Response('', { status: 404 }) : undefined) });
  assert.equal((await clean({ registry: gone.registry, remove: true, log: quiet })).deleted.length, 2);
});
