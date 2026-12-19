// The Factories row's red count of failed runs not looked at yet (components/FactoriesLink.tsx; shared/run-failures.ts),
// and a run that ended as failed drawn as failed, never as finished.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { RUN_FILTERS } from '../src/factories/floorModel.ts';

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('the row and the rail count failures by the one rule, in red, and both are the Factories row', () => {
  const link = src('components/FactoriesLink.tsx');
  assert.match(link, /unseenFailures\(s\.workflows\?\.runs \?\? \[\], s\.seen\)/);
  assert.match(link, /className="pr-count pr-tone-red"/);
  assert.match(link, /status-dot rail-dot red/);
  assert.match(src('components/Sidebar.tsx'), /factories: factoriesOn && <FactoriesLink /);
  assert.match(src('components/SidebarRail.tsx'), /factories: factoriesOn && <FactoriesRailButton /);
});

test('opening any Factories page marks the failures it counts as looked at, on the account\'s record', () => {
  assert.match(src('factories/FactoriesRoute.tsx'), /useMarkFailuresSeen\(\);/);
  assert.match(src('components/FactoriesLink.tsx'), /call\('\/api\/seen', \{ method: 'POST', body: JSON\.stringify\(\{ runs:/);
});

test('a run that ended as failed has its own status, mark and filter', () => {
  assert.match(src('factories/floorModel.ts'), /if \(endedFailed\(run\) \|\| \(run\.state === 'ended' && endingOf\(run\) === 'failed'\)\) return 'Failed';/);
  assert.match(src('factories/RunMarks.tsx'), /status === 'Failed'\) return <ToneMark tone="failed"/);
  assert.ok((RUN_FILTERS as readonly string[]).includes('Failed'));
});
