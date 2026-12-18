import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { act, createElement as h } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

test('a read-only transcript keeps its text readable and its reading controls usable, and disables what would act', async () => {
  await withDesktopDOM(async (vite, root) => {
    Object.assign(globalThis, { MutationObserver: (window as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver });
    const { ReadOnlyTranscript } = await vite.ssrLoadModule('/src/components/ReadOnlyTranscript.tsx');
    const acted: string[] = [];
    const rows = (more: boolean) => [
      h('p', { key: 'text' }, 'The suite passed on the second try.'),
      h('button', { key: 'approve', type: 'button', onClick: () => acted.push('approve') }, h('span', { className: 'label' }, 'Approve')),
      h('button', { key: 'menu', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onClick: () => acted.push('menu') }, 'More'),
      h('div', { key: 'fake', role: 'button', tabIndex: 0, onClick: () => acted.push('fake') }, 'Reply'),
      h('details', { key: 'fold' }, h('summary', null, 'Ran 3 commands'), h('pre', null, 'ok 12 tests')),
      h('button', { key: 'show', type: 'button', 'aria-expanded': 'false', onClick: () => acted.push('show') }, 'Show output'),
      h('button', { key: 'copy', type: 'button', 'aria-label': 'Copy the response', onClick: () => acted.push('copy') }, '⧉'),
      h('textarea', { key: 'draft', defaultValue: 'A reply left unsent' }),
      ...(more ? [h('button', { key: 'late', type: 'button', onClick: () => acted.push('late') }, 'Retry')] : []),
    ];
    const draw = (more: boolean) => act(() => root.render(h(ReadOnlyTranscript, { label: 'Archived conversation, read only' }, rows(more))));
    await draw(false);
    const region = document.querySelector('.read-only-transcript')!;
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.getAttribute('aria-label'), 'Archived conversation, read only');
    // Nothing hides the text from assistive tech or selection.
    assert.equal(document.querySelector('[inert], [aria-hidden="true"]'), null);
    assert.match(region.textContent ?? '', /The suite passed on the second try\.[\s\S]*ok 12 tests/);

    const byText = (text: string) => [...region.querySelectorAll('button, [role="button"]')].find((el) => el.textContent === text || el.getAttribute('aria-label') === text)!;
    for (const name of ['Approve', 'More', 'Reply']) {
      const el = byText(name);
      assert.equal(el.getAttribute('aria-disabled'), 'true', name);
      assert.equal(el.getAttribute('tabindex'), '-1', name);
    }
    assert.ok(byText('Approve').hasAttribute('disabled'));
    for (const name of ['Show output', 'Copy the response']) {
      const el = byText(name);
      assert.equal(el.hasAttribute('disabled'), false, name);
      assert.equal(el.getAttribute('aria-disabled'), null, name);
    }
    const textarea = region.querySelector('textarea')!;
    assert.ok(textarea.hasAttribute('readonly'));
    assert.equal(textarea.hasAttribute('disabled'), false, 'a draft stays readable and selectable');
    assert.equal(region.querySelector('summary')!.hasAttribute('aria-disabled'), false);

    const click = (el: Element) => act(() => { el.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true })); });
    const key = (el: Element, k: string) => act(() => { el.dispatchEvent(Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), { key: k })); });
    await click(byText('Approve').querySelector('.label')!);
    await click(byText('Reply'));
    await key(byText('Reply'), 'Enter');
    await click(byText('Show output'));
    await click(byText('Copy the response'));
    assert.deepEqual(acted, ['show', 'copy']);

    // A row drawn later (the list is virtualized) is locked as it arrives.
    await draw(true);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    const late = byText('Retry');
    assert.ok(late.hasAttribute('disabled'));
    assert.equal(late.getAttribute('tabindex'), '-1');
  });
});

test('the archived chat is read only without inert, and its scroll area takes the keyboard', () => {
  const source = readFileSync(new URL('../src/components/ArchivedChat.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /<div inert|\binert\b>/);
  assert.match(source, /<ReadOnlyTranscript label=/);
  assert.match(source, /className="archived-chat-body" ref=\{scroll\} tabIndex=\{0\}/);
  assert.match(source, /scrollToMessage\(id\)/);
});
