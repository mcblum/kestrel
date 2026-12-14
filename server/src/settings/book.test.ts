import { describe, expect, it } from 'vitest';
import { memoryPersistence } from '../persistence/memory.ts';
import { ReviewPrefs } from '../review-settings/prefs.ts';
import type { ProjectNames } from '../shared/account-settings.ts';
import { accountSettingStore, SETTINGS_BOOK_KEY, SettingsBook } from './book.ts';

const names = async (): Promise<ProjectNames> => ({ scopeOf: (id) => (id === 'p1' ? 'account|github.com/acme/app' : null), idsOf: (s) => (s === 'account|github.com/acme/app' ? ['p1'] : []) });

describe('the account settings book under the settings’ own stores', () => {
  it('takes in a local value once, only what differs from the default, and keeps the old key', async () => {
    const db = memoryPersistence();
    await db.putSetting('review-requests', JSON.stringify({ mode: 'start', projects: ['p1'], show: 'page' }));
    await db.putSetting('session-timeout-minutes', '30');
    const book = new SettingsBook(db);
    const store = accountSettingStore(db, book, names);
    const reviews = new ReviewPrefs({ settings: store });
    expect((await reviews.current()).projects).toEqual(['p1']);
    // `mode` is each computer's own: read from the local key, never a field.
    expect((await reviews.current()).mode).toBe('start');
    const fields = JSON.parse((await db.getSetting(SETTINGS_BOOK_KEY))!) as Record<string, unknown>;
    expect(Object.keys(fields).sort()).toEqual(['review-requests|projects', 'review-requests|projects|@account|github.com/acme/app']);
    expect(await db.getSetting('review-requests')).not.toBeNull();
  });

  it('writes a change into the book, and a cleared property as a cleared field', async () => {
    const db = memoryPersistence();
    const book = new SettingsBook(db);
    // Who does what is kept in a book of its own since Factories (who-does-what/book.ts); any account setting shows this.
    const store = accountSettingStore(db, book, names);
    await store.putSetting('review-rounds', JSON.stringify({ rounds: 4 }));
    expect((await book.book())['review-rounds|rounds']?.[1]).toBe(4);
    expect(JSON.parse((await store.getSetting('review-rounds'))!)).toEqual({ rounds: 4 });
    await db.putSetting('review-rounds', JSON.stringify({ rounds: 1 }));
    expect(JSON.parse((await store.getSetting('review-rounds'))!)).toEqual({ rounds: 4 });
  });

  it('passes every other key through to the settings table', async () => {
    const db = memoryPersistence();
    const store = accountSettingStore(db, new SettingsBook(db), names);
    await store.putSetting('keep-awake', 'true');
    expect(await db.getSetting('keep-awake')).toBe('true');
  });

  it('tells its account listeners only of a change from the account', async () => {
    const db = memoryPersistence();
    const book = new SettingsBook(db);
    let heard = 0;
    book.onAccountChange(() => void (heard += 1));
    await book.set({ 'git|startFromLatest': false });
    expect(heard).toBe(0);
    await book.saveBook({ ...(await book.book()), 'git|autopilot': [Date.now() + 1000, { offer: false }] }, await book.book());
    expect(heard).toBe(1);
  });
});
