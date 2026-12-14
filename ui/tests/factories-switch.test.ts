// Settings → Experimental → Enable factories (shared/factories-switch.ts): the section is there, last before Archived,
// and every Factories surface of the window follows the switch by the one hook: the top menu's row (full and rail),
// Settings → Factories, the factories routes (a plain "Factories is off" page) and what is news.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseViewPath, SETTINGS_SECTIONS, viewPath } from '@kestrel/server/routes';
import { FACTORIES_OFF, FACTORIES_SETTING } from '@kestrel/server/factories-switch';

const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

test('Experimental is a settings section of its own, last before Archived, and its link survives a round trip', () => {
  const at = SETTINGS_SECTIONS.indexOf('experimental');
  assert.ok(at > 0);
  assert.equal(SETTINGS_SECTIONS[at + 1], 'archived');
  const view = parseViewPath('#/settings/experimental');
  assert.deepEqual(view, { kind: 'settings', section: 'experimental' });
  assert.equal(viewPath(view), '#/settings/experimental');
  assert.match(FACTORIES_OFF, new RegExp(FACTORIES_SETTING.replace(/[→]/g, '.')));
});

test('the switch is read by one hook, from the account\'s view, off until the server says otherwise', () => {
  assert.match(src('factoriesSwitch.ts'), /s\.agents\?\.factories \?\? false/);
  assert.match(src('factoriesSwitch.ts'), /\/api\/agent-book\/factories/);
  const setting = src('components/ExperimentalSetting.tsx');
  assert.match(setting, /type="checkbox"/);
  assert.match(setting, /setFactoriesOn\(e\.target\.checked\)/);
  assert.doesNotMatch(setting, />\s*Save\b/);
});

test('the top menu\'s row, Settings → Factories and the routes follow the switch', () => {
  for (const file of ['components/Sidebar.tsx', 'components/SidebarRail.tsx']) {
    const s = src(file);
    assert.match(s, /useFactoriesOn\(\)/, file);
    assert.match(s, /factories: factoriesOn && </, file);
  }
  const settings = src('pages/SettingsPage.tsx');
  assert.match(settings, /\{factoriesOn && item\('factories'\)\}/);
  assert.match(settings, /section === 'factories' && !factoriesOn \? \(\s*<FactoriesOff \/>/);
  assert.match(settings, /item\('experimental'\)\}\s*\{item\('archived'\)\}/);
  const page = src('pages/WorkspacePage.tsx');
  assert.match(page, /view\.kind === 'factories'\) return <FactoriesGate/);
  assert.match(page, /useFactoriesOn\(\) \? <FactoriesRoute view=\{view\} \/> : <FactoriesOff \/>/);
  assert.match(src('factories/FactoriesOff.tsx'), /FACTORIES_OFF/);
});

test('nothing of Factories is news while it is off; the pull request workflow\'s runs still go in', () => {
  const notifier = src('notifier.ts');
  assert.match(notifier, /const factoriesOn = state\.agents\?\.factories \?\? false/);
  assert.match(notifier, /isBuiltInWorkflow\(r\.workflow\.id\)/);
  assert.match(notifier, /state\.factories && factoriesOn \?/);
});
