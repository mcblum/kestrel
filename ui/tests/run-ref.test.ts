// A run an agent names by its id is drawn as a link with the run's title (components/RunRef.tsx).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { act } from 'react';
import { withDesktopDOM } from './desktop-dom.ts';

const ID = 'cfae4d7f-1111-4111-8111-111111111111';
const run = (id: string, title: string) => ({ id, state: 'waiting', lead: null, at: null, workflow: { id: 'w1', version: 1, name: 'Watch' }, input: { kind: 'you', text: 'x', title, session: null }, data: {} });

test('a run id in an agent\'s words is a link with the run\'s title, and anything else stays as written', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { appStore } = await vite.ssrLoadModule('/src/store.ts');
    const { Markdown } = await vite.ssrLoadModule('/src/components/Markdown.tsx');
    Object.assign(appStore.get(), { agents: { factories: true }, workflows: { workflows: [], runs: [run(ID, 'Check Transmission'), run('aaaaaaaa-1111-4111-8111-111111111111', 'One'), run('aaaaaaaa-2222-4111-8111-111111111111', 'Two')] } });
    const draw = async (text: string, runs = true) => {
      await act(() => root.render(h(Markdown, { key: text + runs, text, runs })));
      return { text: document.querySelector('p, pre')?.textContent, links: [...document.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]) };
    };
    const link = ['Check Transmission', `#/factories/w/w1/runs/${ID}`];

    assert.deepEqual(await draw('P22 needs you to resume run cfae4d7f and answer its gate.'), { text: 'P22 needs you to resume run Check Transmission and answer its gate.', links: [link] });
    assert.deepEqual((await draw('Resume cfae4d7f.')).links, [link]);
    assert.deepEqual((await draw(`**Resume** \`cfae4d7f\` or ${ID}`)).links, [link, link]);
    // A link the agent wrote keeps its own words.
    assert.deepEqual((await draw(`[the run cfae4d7f](#/factories/w/w1/runs/${ID})`)).links, [['the run cfae4d7f', link[1]]]);
    // Not a run, more than one run, part of something longer, and a code block.
    for (const text of ['Commit deadbeef is in.', 'Run aaaaaaaa is one of two.', 'See src/cfae4d7f and cfae4d7f-old and cfae4d7f.log', '```\ncfae4d7f\n```'])
      assert.deepEqual((await draw(text)).links, [], text);
    assert.equal((await draw('Commit deadbeef is in.')).text, 'Commit deadbeef is in.');
    // Inline code that names no run stays code.
    await draw('Commit `deadbeef` is in.');
    assert.equal(document.querySelector('p code')?.textContent, 'deadbeef');
    // Somebody else's text is left alone.
    assert.deepEqual((await draw('Run cfae4d7f', false)).links, []);
  });
});

test('a next step\'s question and its headline name a run by its title', async () => {
  await withDesktopDOM(async (vite, root) => {
    const { appStore } = await vite.ssrLoadModule('/src/store.ts');
    const { NextStepBox } = await vite.ssrLoadModule('/src/components/Cards.tsx');
    Object.assign(appStore.get(), { agents: { factories: true }, workflows: { workflows: [], runs: [run(ID, 'Check Transmission')] } });
    const next = { recap: 'It waits.', headline: 'Run cfae4d7f waits', ask: 'Resume run cfae4d7f?', replies: ['Resume'] };
    await act(() => root.render(h(NextStepBox, { next, sessionId: 's', onReply: () => {} })));
    assert.equal(document.querySelector('.interaction-card-title')?.textContent, 'Resume run Check Transmission?');
    assert.equal(document.querySelector('.next-recap strong')?.textContent, 'Run Check Transmission waits');
    assert.deepEqual([...document.querySelectorAll('a')].map((a) => a.getAttribute('href')), Array(2).fill(`#/factories/w/w1/runs/${ID}`));
  });
});
