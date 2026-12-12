import { describe, expect, it } from 'vitest';
import { missingFolders, missingText, moveBatches, SHOWN_MOVES_BYTES, SHOWN_MOVES_MAX, moveOf, movedPath, offerText } from './folder-moves.ts';

describe('what a folder move says about the others', () => {
  it('is the parents that changed, with the shared ends set aside', () => {
    expect(moveOf('/u/Code/site', '/u/Projects/site')).toEqual({ from: '/u/Code', to: '/u/Projects' });
    expect(moveOf('/u/site', '/u/Code/site')).toEqual({ from: '/u', to: '/u/Code' });
    expect(moveOf('/u/Code/a/site', '/u/All/a/site')).toEqual({ from: '/u/Code', to: '/u/All' });
  });

  it('says nothing when only the folder name changed, or nothing did', () => {
    expect(moveOf('/u/Code/site', '/u/Code/web')).toBeNull();
    expect(moveOf('/u/Code/site', '/u/Code/site')).toBeNull();
  });

  it('works with Windows separators', () => {
    expect(moveOf('C:\\Code\\site', 'D:\\All\\site', '\\')).toEqual({ from: 'C:\\Code', to: 'D:\\All' });
    expect(movedPath('C:\\Code\\shop', { from: 'C:\\Code', to: 'D:\\All' }, '\\')).toBe('D:\\All\\shop');
  });

  it('places a path under the new parent only when it was under the old one', () => {
    const move = { from: '/u/Code', to: '/u/Projects' };
    expect(movedPath('/u/Code/shop', move)).toBe('/u/Projects/shop');
    expect(movedPath('/u/Code/a/b', move)).toBe('/u/Projects/a/b');
    expect(movedPath('/u/Code', move)).toBe('/u/Projects');
    expect(movedPath('/u/Coder/shop', move)).toBeNull();
  });

  it('words the offer', () => {
    expect(offerText(1, { from: '/a', to: '/b' })).toBe('1 other folder was in /a and is in /b now.');
    expect(offerText(3, { from: '/a', to: '/b' })).toBe('3 other folders were in /a and are in /b now.');
  });
});

describe('folders not found', () => {
  const site = { id: 's', name: 'Site', folders: [{ id: 'a', path: '/u/Code/site', isGit: true }, { id: 'b', path: '/u/Code/notes', isGit: false }] };
  const away = { id: 'w', name: 'Wren', away: true as const, folders: [{ id: 'c', path: '/elsewhere/wren', isGit: true }] };

  it('lists the folders of this computer’s projects that are not on disk', () => {
    expect(missingFolders([site], (p) => p === '/u/Code/notes')).toEqual([{ projectId: 's', projectName: 'Site', folderId: 'a', path: '/u/Code/site' }]);
  });

  it('never counts a project only another computer has', () => {
    expect(missingFolders([away], () => false)).toEqual([]);
  });

  it('says how many and where', () => {
    const m = (projectName: string) => ({ projectId: projectName, projectName, folderId: projectName, path: '/' });
    expect(missingText([m('Site')])).toBe('1 folder in Site');
    expect(missingText([m('Site'), m('Shop')])).toBe('2 folders in Site and Shop');
    expect(missingText([m('Site'), m('Shop'), m('Wren'), m('Wren')])).toBe('4 folders in 3 projects');
  });
});

describe('the dialog\'s list, sent in requests the server takes (review finding 6)', () => {
  const bytes = (batch: unknown[]) => new TextEncoder().encode(JSON.stringify({ folders: batch })).length;
  const item = (i: number) => ({ projectId: `p${i}`, folderId: `f${i}`, from: `/u/${'a'.repeat(150)}/${i}`, to: `/v/${'b'.repeat(150)}/${i}` });

  it('cuts a list over the body cap into batches under both limits, keeping every folder in order', () => {
    const items = Array.from({ length: 450 }, (_, i) => item(i));
    expect(bytes(items)).toBeGreaterThan(64 * 1024);
    const batches = moveBatches(items);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(SHOWN_MOVES_MAX);
      expect(bytes(batch)).toBeLessThan(SHOWN_MOVES_BYTES + 100);
    }
    expect(batches.flat()).toEqual(items);
  });

  it('sends a short list as one request, and an empty one as none', () => {
    expect(moveBatches([item(1), item(2)])).toEqual([[item(1), item(2)]]);
    expect(moveBatches([])).toEqual([]);
  });
});
