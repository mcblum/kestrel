// Which computers take factory work: each read from what it published, and the workflow's page told when every computer
// it runs on has it off.
import { describe, expect, it } from 'vitest';
import { factoryComputersOf, factoryComputersOff, factoryWorkOf, type FactoryComputer } from './factory-computers.ts';
import { asDesktopUpdateSettings, asNodeSettings, computerSettingRefusal } from '@kestrel/agent-contract/shared/computer-settings';

const NODE_SETTINGS = { name: 'Worker', remoteStarts: true, agent: 'claude', model: '', mode: 'ask', autoReviews: false, projects: 'every', push: true, followDesktopVersion: true };
const rows: FactoryComputer[] = [{ id: 'dev-a', name: 'Studio', takes: false }, { id: 'dev-b', name: 'Worker', takes: false }, { id: 'dev-c', name: 'Laptop', takes: null }];

describe('factory work', () => {
  it('is read from the record a computer published: off only when it says so, on from before the setting, unknown with none', () => {
    const node = asNodeSettings({ ...NODE_SETTINGS, factoryWork: false })!;
    expect(factoryWorkOf({ node: { settings: node, facts: {} as never } })).toBe(false);
    expect(factoryWorkOf({ node: { settings: asNodeSettings(NODE_SETTINGS)!, facts: {} as never } })).toBe(true);
    expect(factoryWorkOf({ desktopUpdate: asDesktopUpdateSettings({ restartWhenIdle: true, factoryWork: false })! })).toBe(false);
    expect(factoryWorkOf({ desktopUpdate: asDesktopUpdateSettings({ restartWhenIdle: true })! })).toBe(true);
    expect(factoryWorkOf({})).toBe(true);
    expect(factoryWorkOf(null)).toBeNull();
  });

  it('a desktop takes it from another computer as it takes the update switch; the node-only settings stay a node’s', () => {
    expect(computerSettingRefusal('factoryWork', true, 'desktop')).toBeNull();
    expect(computerSettingRefusal('push', true, 'desktop')).toContain('is not a setting of a desktop');
    expect(asNodeSettings({ ...NODE_SETTINGS, factoryWork: 'yes' })).toBeNull();
  });

  it('the page says so only when every computer the workflow runs on is known to be off', () => {
    expect(factoryComputersOf(['Studio', 'dev-b'], rows).map((c) => c.id)).toEqual(['dev-a', 'dev-b']);
    expect(factoryComputersOff('Triage', ['Studio', 'Worker'], rows)).toBe('None of the computers "Triage" runs on (Studio, Worker) takes factory work, so nothing that arrives for it starts. Switch one on in Settings → Factories → Computers.');
    expect(factoryComputersOff('Triage', ['Studio'], rows)).toBe('Studio, the computer "Triage" runs on, does not take factory work, so nothing that arrives for it starts. Switch one on in Settings → Factories → Computers.');
    // A computer that published nothing may still take it; with no list, every computer counts.
    expect(factoryComputersOff('Triage', ['Studio', 'Laptop'], rows)).toBeNull();
    expect(factoryComputersOff('Triage', [], rows)).toBeNull();
    expect(factoryComputersOff('Triage', ['Elsewhere'], rows)).toBeNull();
  });
});
