// What a worker node publishes for its page: the status facts in words, from the same value `status` prints.
import { describe, expect, test } from 'vitest';
import { asNodeFacts, asNodePublished, FACT_MAX, hasBrowser, nodeFactsOf } from '@kestrel/agent-contract/shared/node-facts';
import { NO_BROWSER, statusFor } from './node-status-fixture.ts';

describe('nodeFactsOf', () => {
  test('words each fact the page shows, without its label', () => {
    const facts = nodeFactsOf(statusFor({ canRun: ['claude'] }));
    expect(facts.agents.claude).toBe('Can run');
    expect(facts.agents.codex).toBe('Not available.');
    expect(facts.sandbox).toBe('Available');
    expect(facts.lingering).toContain('On:');
    // 9.3 GB is under the warn line (shared/disk-space.ts): said once, with the level for the page's colour.
    expect(facts.freeDisk).toBe('Disk low: 9.3 GB free.');
    expect(facts.diskLevel).toBe('warn');
    expect(facts.git.startsWith('Git:')).toBe(false);
    expect(facts.projects).toBe('Not read yet.');
  });

  test('says no path and no user name the status would not', () => {
    const json = JSON.stringify(nodeFactsOf(statusFor({ lingering: 'off', sandbox: false })));
    expect(json).not.toContain('/home/node');
    expect(json).not.toContain('nodeuser');
    expect(json).toContain('kestrel node configure');
  });

  test('a long projects line is cut, so the record stays small', () => {
    const status = statusFor();
    const many = { here: 1, notHere: 400, cloning: 0, mode: 'every' as const, notCloned: Array.from({ length: 400 }, (_, i) => ({ name: `Project ${i}`, why: 'The key cannot read it.' })), kept: [], lowDisk: null, where: '~/.kestrel/projects' };
    const facts = nodeFactsOf({ ...status, projects: many });
    expect(facts.projects.length).toBe(FACT_MAX);
    expect(asNodeFacts(facts)).toEqual(facts);
  });
});

describe('the browser fact', () => {
  test('says whether the browser tools work there, in the words status uses', () => {
    const ready = nodeFactsOf(statusFor());
    expect(ready.browser).toEqual({ ready: true, text: expect.stringContaining('headless, installed by Kestrel') });
    expect(hasBrowser(ready)).toBe(true);
    const none = nodeFactsOf(statusFor({ browser: NO_BROWSER }));
    expect(none.browser).toMatchObject({ ready: false, text: expect.stringMatching(/^Not available\./) });
    expect(hasBrowser(none)).toBe(false);
    expect(asNodeFacts(none)).toEqual(none);
  });

  test('a node from before it says nothing, which is no browser', () => {
    const { browser: _browser, ...old } = nodeFactsOf(statusFor());
    expect(asNodeFacts(old)).toEqual(old);
    expect(hasBrowser(asNodeFacts(old))).toBe(false);
    expect(hasBrowser(null)).toBe(false);
    expect(asNodeFacts({ ...old, browser: { ready: 'yes', text: 'x' } })).toEqual(old);
  });
});

describe('asNodePublished', () => {
  test('needs both its settings and its facts', () => {
    const facts = nodeFactsOf(statusFor());
    const settings = { name: 'Worker node 1', remoteStarts: true, agent: 'claude', model: '', mode: 'ask', autoReviews: false, projects: 'every', push: true, followDesktopVersion: true };
    expect(asNodePublished({ settings, facts })).toEqual({ settings, facts });
    expect(asNodePublished({ settings })).toBeNull();
    expect(asNodePublished({ settings, facts: { ...facts, git: 'x'.repeat(FACT_MAX + 1) } })).toBeNull();
  });
});
