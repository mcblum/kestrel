import { describe, expect, it } from 'vitest';
import { stampSet, type Fields } from '@kestrel/agent-contract/shared/arrangement';
import { arrivingSettings, changesOfSetting, fieldsOfSetting, migrationOfSetting, settingOfFields, travellingSettings, type AccountSetting, type ProjectNames } from './account-settings.ts';

const REVIEWS: AccountSetting = { key: 'review-requests', area: 'reviews', shape: 'object', fallback: { mode: 'list', projects: 'all', announce: false }, local: ['mode'], projects: { prop: 'projects', kind: 'list' } };
const KNOWLEDGE: AccountSetting = { key: 'knowledge-base', area: 'workflow', shape: 'object', fallback: { projectId: null, fetchMinutes: 30 }, projects: { prop: 'projectId', kind: 'one' } };
const TIMEOUT: AccountSetting = { key: 'timeout', area: 'workflow', shape: 'value', fallback: 30 };
const ENTRIES = [REVIEWS, KNOWLEDGE, TIMEOUT];

const names: ProjectNames = {
  scopeOf: (id) => ({ p1: 'account|github.com/acme/app', plain: 'plain' } as Record<string, string>)[id] ?? null,
  idsOf: (scope) => (scope === 'account|github.com/acme/app' ? ['p1'] : scope === 'plain' ? ['plain'] : []),
};
const book = (values: Record<string, unknown>): Fields => stampSet({}, values as never, 1);

describe('the account settings as fields', () => {
  it('lays an object out a field per property, names projects by their account name, and leaves local properties out', () => {
    expect(fieldsOfSetting(REVIEWS, { mode: 'start', projects: ['p1', 'gone'], announce: true }, names)).toEqual({
      'review-requests|projects': 'list',
      'review-requests|projects|@account|github.com/acme/app': true,
      'review-requests|announce': true,
    });
    expect(fieldsOfSetting(KNOWLEDGE, { projectId: 'p1', fetchMinutes: 10 }, names)).toEqual({ 'knowledge-base|projectId': 'account|github.com/acme/app', 'knowledge-base|fetchMinutes': 10 });
    expect(fieldsOfSetting(TIMEOUT, 45, names)).toEqual({ timeout: 45 });
  });

  it('reads the setting back by this computer’s project ids, with its own local properties', () => {
    const fields = book(fieldsOfSetting(REVIEWS, { projects: ['p1', 'plain'], announce: true }, names));
    expect(settingOfFields(REVIEWS, fields, names, { mode: 'start', announce: false })).toEqual({ mode: 'start', projects: ['p1', 'plain'], announce: true });
    expect(settingOfFields(REVIEWS, {}, names)).toBeNull();
    expect(settingOfFields(KNOWLEDGE, book({ 'knowledge-base|projectId': 'account|elsewhere/none' }), names)).toEqual({ projectId: null });
  });

  it('clears a field the new value no longer has, and sets only what changed', () => {
    const fields = book({ 'review-requests|announce': true, 'review-requests|projects': 'list', 'review-requests|projects|@account|github.com/acme/app': true });
    expect(changesOfSetting(REVIEWS, fields, { projects: 'all', announce: true }, names)).toEqual({ 'review-requests|projects': 'all', 'review-requests|projects|@account|github.com/acme/app': null });
  });

  it('a computer without a project picked elsewhere keeps it in the list when it saves an unrelated change', () => {
    // Mac mini picked p1 and a project only the node has; this computer has p1 alone and turns announce on.
    const elsewhere = 'account|github.com/acme/node-only';
    const fields = book({ 'review-requests|announce': false, 'review-requests|projects': 'list', 'review-requests|projects|@account|github.com/acme/app': true, [`review-requests|projects|@${elsewhere}`]: true });
    const shown = settingOfFields(REVIEWS, fields, names) as { projects: string[] };
    expect(shown.projects).toEqual(['p1']);
    expect(changesOfSetting(REVIEWS, fields, { ...shown, announce: true }, names)).toEqual({ 'review-requests|announce': true });
    // Taking p1 out here clears p1 only.
    expect(changesOfSetting(REVIEWS, fields, { ...shown, projects: [] }, names)).toEqual({ 'review-requests|projects|@account|github.com/acme/app': null });
  });

  it('migrates only what differs from the default', () => {
    expect(migrationOfSetting(REVIEWS, { mode: 'start', projects: 'all', announce: false }, names)).toEqual({});
    expect(migrationOfSetting(REVIEWS, { mode: 'list', projects: ['p1'], announce: false }, names)).toEqual({ 'review-requests|projects': 'list', 'review-requests|projects|@account|github.com/acme/app': true });
    expect(migrationOfSetting(TIMEOUT, 30, names)).toEqual({});
    expect(migrationOfSetting(TIMEOUT, 60, names)).toEqual({ timeout: 60 });
    expect(migrationOfSetting(TIMEOUT, null, names)).toEqual({});
  });

  it('never sends a plain folder, a project kept off, a field of no setting, or text shaped like a key', () => {
    const fields = book({
      'review-requests|projects|@plain': true,
      'review-requests|projects|@account|github.com/acme/app': true,
      'review-requests|projects|@account|github.com/acme/secret': true,
      'review-requests|instructions': `Use the token ${'ghp' + '_abcdefghijklmnopqrstuvwxyz0123456789'} to read it`,
      'knowledge-base|projectId': 'plain',
      'other|thing': 1,
      timeout: 45,
    });
    expect(Object.keys(travellingSettings(ENTRIES, fields, new Set(['account|github.com/acme/secret']))).sort()).toEqual(['review-requests|projects|@account|github.com/acme/app', 'timeout']);
    expect(Object.keys(arrivingSettings(ENTRIES, book({ 'other|thing': 1, timeout: 50 })))).toEqual(['timeout']);
  });
});
