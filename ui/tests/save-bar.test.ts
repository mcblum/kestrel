// The Save bar speaks for the editors in view, and each draft is saved or discarded as its editor left it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { act, createElement } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

interface Editor { what: string; value?: string; changed?: boolean; hidden?: boolean; save?: () => Promise<boolean> }

const settle = async () => { for (let n = 0; n < 4; n++) await act(() => new Promise((resolve) => setTimeout(resolve, 5))); };
const press = async (text: string) => {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent === text && !b.disabled);
  assert.ok(found, `a button reading ${text}`);
  await act(async () => found.click());
  await settle();
};

/** Draws the editors above one Save bar; `log` holds what each saved or went back to. */
async function withEditors(work: (draw: (editors: Editor[]) => Promise<void>, log: string[]) => Promise<void>): Promise<void> {
  await withDesktopDOM(async (vite, root) => {
    const { SaveBar } = await vite.ssrLoadModule('/src/components/SaveBar.tsx');
    const { useDraft } = await vite.ssrLoadModule('/src/unsaved.ts');
    const log: string[] = [];
    const Field = ({ what, value = '', changed = true, hidden = false, save }: Editor) => createElement('section', { hidden }, createElement('i', {
      ref: useDraft({ what, changed, problem: null, save: save ?? (async () => { log.push(`save ${what} ${value}`.trim()); return true; }), discard: () => log.push(`discard ${what} ${value}`.trim()) }),
    }));
    await work((editors) => act(async () => root.render(createElement('div', null, ...editors.map((e) => createElement(Field, { key: e.what, ...e })), createElement(SaveBar)))), log);
    await act(async () => root.render(null));
  });
}

test('saves and discards only the sections in view', async () => {
  await withEditors(async (draw, log) => {
    await draw([{ what: 'Name' }, { what: 'Scripts', hidden: true }]);
    await press('Save changes');
    await press('Discard');
    assert.deepEqual(log, ['save Name', 'discard Name']);
  });
});

test('Discard goes back to what is stored now, not to what was stored when the bar was last drawn', async () => {
  await withEditors(async (draw, log) => {
    await draw([{ what: 'Name', value: 'Orchard' }]);
    await draw([{ what: 'Name', value: 'Renamed elsewhere' }]);
    await press('Discard');
    assert.deepEqual(log, ['discard Name Renamed elsewhere']);
  });
});

test('a draft edited, or taken off the page, while the one before it saves is saved as it is then, or not at all', async () => {
  for (const [after, expected] of [[[{ what: 'Scripts', value: 'new' }], ['save Scripts new']], [[], []]] as const) {
    await withEditors(async (draw, log) => {
      let go!: (stored: boolean) => void;
      const first: Editor = { what: 'Name', save: () => new Promise((resolve) => { go = resolve; }) };
      await draw([first, { what: 'Scripts', value: 'old' }]);
      await press('Save changes');
      await draw([first, ...after]);
      go(true);
      await settle();
      assert.deepEqual(log, expected);
    });
  }
});
