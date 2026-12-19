// Runs after the provider process has exited. Only enumerated fields reach the public project.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

const versionPattern = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/;
const providers = ['claude', 'codex', 'opencode'];
const scenarios = ['reply', 'follow-up', 'resume', 'edit-approve', 'edit-deny', 'readonly', 'auto-command', 'stop', 'kestrel-tool', 'question',
  'delegate', 'tool-refused', 'send-now', 'stop-tool', 'sandbox-outside', 'user-mcp', 'attachment', 'compact'];
const issues = {
  'known incompatibility': 'A known incompatibility was reproduced.',
  'contract failure': 'The CLI failed the adapter compatibility probe.',
  'session failure': 'A scripted session failed.',
  'live session failure': 'A real-model session failed.',
  'suite failure': 'A regression test failed with this version.',
};

export function publicResults(summary, run) {
  const { release, commit, platform, started, reports } = summary;
  if (!/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(release) || !/^[0-9a-f]{40}$/.test(commit)
    || !/^(darwin|linux|win32)-(arm64|x64)$/.test(platform) || !Number.isFinite(Date.parse(started))
    || !/^[a-zA-Z0-9-]{1,80}$/.test(run)) throw Error('Invalid release evidence');
  const results = [];
  for (const row of reports) {
    if (!providers.includes(row.provider) || !versionPattern.test(row.version)) continue;
    const scripted = row.sessions?.scripted;
    let detail;
    if (Object.hasOwn(issues, row.status)) {
      detail = issues[row.status];
      const failures = (scripted?.failed ?? []).map((f) => f.id).filter((id) => scenarios.includes(id));
      if (failures.length) detail += ' Failed scenarios: ' + failures.join(', ') + '.';
    } else {
      const complete = row.status === 'pass' && row.probe?.status === 'pass' && scripted?.status === 'pass'
        && scripted.counts?.pass === scenarios.length && scripted.counts.fail === 0 && scripted.counts.skipped === 0
        && scripted.counts.inconclusive === 0 && row.failures?.versionOnly?.length === 0
        && ['server', 'app', 'ui'].every((suite) => row.suite?.[suite]?.total > 0 && row.suite[suite].passed > 0 && !row.suite[suite].error)
        && Object.values(row.sessions).every((backend) => backend.status === 'pass' && backend.counts?.pass > 0
          && backend.counts.fail === 0 && backend.counts.inconclusive === 0 && backend.counts.skipped === 0);
      if (!complete) continue;
      const live = Object.entries(row.sessions).filter(([name]) => name !== 'scripted')
        .reduce((count, [, backend]) => count + backend.counts.pass, 0);
      detail = `Adapter probe and ${scripted.counts.pass} scripted scenarios passed${live ? `, plus ${live} real-model scenarios` : ''}.`;
    }
    results.push({ provider: row.provider, version: row.version, status: row.status === 'pass' ? 'passed' : 'issue',
      detail, testedAt: started, run });
  }
  return { schema: 1, release, platform, commit, results };
}

export function mergeResults(previous, next) {
  if (previous && ['release', 'platform', 'commit', 'schema'].some(k => previous[k] !== next[k])) throw Error('Release identity changed');
  const rows = new Map((previous?.results ?? []).map(r => [r.provider + '@' + r.version, r]));
  for (const row of next.results) {
    const key = row.provider + '@' + row.version;
    if (!rows.has(key) || Date.parse(rows.get(key).testedAt) < Date.parse(row.testedAt)) rows.set(key, row);
  }
  return { ...next, results: [...rows.values()] };
}

export async function publish(next, token, request = fetch) {
  if (!next.results.length) return;
  if (!token) throw Error('Missing compatibility publisher token');
  const path = encodeURIComponent(`compatibility/${next.release}/${next.platform}.json`);
  const url = 'https://starfish.nationalmachine.io/api/v4/projects/kestrel%2Freleases/repository/files/' + path;
  const headers = { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json' };
  for (let attempt = 0; attempt < 4; attempt++) {
    const opts = { headers, redirect: 'error', signal: AbortSignal.timeout(20000) };
    const read = await request(url + '?ref=main', opts);
    if (!read.ok && read.status !== 404) throw Error(`Reading compatibility returned HTTP ${read.status}`);
    const file = read.ok ? await read.json() : undefined;
    const previous = file && JSON.parse(Buffer.from(file.content, 'base64').toString());
    const merged = mergeResults(previous, next);
    if (JSON.stringify(previous) === JSON.stringify(merged)) return;
    const write = await request(url, { ...opts, method: file ? 'PUT' : 'POST', body: JSON.stringify({
      branch: 'main', content: JSON.stringify(merged, null, 2) + '\n', last_commit_id: file?.last_commit_id,
      commit_message: `Provider checks for Kestrel ${next.release} on ${next.platform}`,
    }) });
    if (write.ok) return;
    if (![400, 409].includes(write.status)) throw Error(`Publishing compatibility returned HTTP ${write.status}`);
  }
  throw Error('Concurrent compatibility feed update or rejected commit');
}

if (import.meta.main) {
  const run = process.env.KESTREL_RUN_ID;
  if (!run || !/^[a-zA-Z0-9-]+$/.test(run)) throw Error('Missing workflow run ID');
  const path = join(homedir(), '.kestrel/provider-checks', 'publication', run + '.json');
  const summary = JSON.parse(await readFile(path, 'utf8'));
  if (summary.release) {
    const feed = publicResults(summary, run);
    if (feed.results.length) {
      // The Mac release publisher uses this same login Keychain item. Acquire it
      // only in the publication stage, after the test processes have exited.
      const token = process.env.COMPATIBILITY_TOKEN || execFileSync('security',
        ['find-generic-password', '-a', 'vireo', '-s', 'gitlab-token', '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      await publish(feed, token);
    }
  }
}
