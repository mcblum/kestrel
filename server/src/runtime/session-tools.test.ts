import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { expectedTools } from '@kestrel/provider-opencode/adapter/started';
import { KESTREL_TOOLS, loadsWithSession, type KestrelToolName } from '@kestrel/agent-contract';
import { memoryPersistence } from '../persistence/memory.ts';
import { SessionRuntime } from '../runtime.ts';
import { FACTORY_TOOLS } from '@kestrel/agent-host/shared/factories-switch';
import { FakeAgents, quiesce } from '../test-agent.ts';
import { turnFactoriesOn } from '../test-factories.ts';
import { Workspace } from '../workspace.ts';
import { sessionOmissions, sessionToolsFor } from './session-tools.ts';

const reviewer = { guest: { hostId: 'author', role: 'review', writes: false }, roleRun: null };
const verifier = { guest: null, roleRun: { kind: 'verify' as const, role: 'qa', brief: 'Try the change', tried: [] } };
const review = { key: 'r', host: 'github' as const, number: 2, sha: 'abc', url: 'https://example.org/pull/2' };

describe('a session’s own tools', () => {
  it('adds the session’s routing and required actions to Claude’s default schemas', () => {
    const extras = (tools: readonly KestrelToolName[]) => KESTREL_TOOLS.filter((name) => loadsWithSession(name, tools) && !loadsWithSession(name));
    expect(extras(sessionToolsFor({}, undefined, false))).toEqual(['factory_request']);
    expect(extras(sessionToolsFor({ review }, undefined, false))).toEqual(['post_review', 'factory_request']);
    expect(extras(sessionToolsFor({}, reviewer, false))).toEqual(['post_review', 'factory_request']);
    expect(extras(sessionToolsFor({}, reviewer, true))).toEqual(['stage_report', 'factory_request']);
    expect(extras(sessionToolsFor({}, verifier, false))).toEqual(['verify_report', 'factory_request']);
    expect(extras(sessionToolsFor({}, verifier, true))).toEqual(['verify_report', 'factory_request']);
    expect(extras(sessionToolsFor({ jobRun: { job: 'j', occurrence: 'o' } }, undefined, false))).toEqual(['job_report', 'factory_request']);
    expect(extras(sessionToolsFor({ purpose: 'foreman' }, undefined, false))).toEqual(['foreman_route']);
    expect(extras(sessionToolsFor({ purpose: 'drafting' }, undefined, false))).toEqual(['factory_draft']);
    expect(extras(sessionToolsFor({ purpose: 'setup' }, undefined, false))).toEqual(['setup_run_step', 'setup_run_command']);
    expect(extras(sessionToolsFor({}, undefined, false, true)).sort()).toEqual(['factory_request', 'handoff', 'move_to_project']);
    expect(loadsWithSession('future_tool')).toBe(false);
  });

  it('keeps deferred tools discoverable, omitting tools exclusive to other sessions only on OpenCode', () => {
    const tools = sessionToolsFor({}, undefined, false);
    expect(sessionOmissions('claude', tools, true)).toEqual([]);
    expect(sessionOmissions('codex', tools, true)).toEqual([]);
    const omitted = sessionOmissions('opencode', tools, true);
    expect(omitted).toEqual([
      'post_review', 'job_report', 'stage_report', 'verify_report', 'factory_draft', 'foreman_route',
      'setup_run_step', 'setup_run_command',
    ]);
    const setup = sessionToolsFor({ purpose: 'setup' }, undefined, false);
    expect(sessionOmissions('opencode', setup, true)).not.toContain('setup_run_step');
    expect(sessionOmissions('opencode', setup, true)).not.toContain('setup_run_command');
    for (const provider of ['claude', 'codex', 'opencode'] as const) {
      const disabled = sessionOmissions(provider, ['factory_draft'], false);
      expect(disabled).toEqual(expect.arrayContaining([...FACTORY_TOOLS]));
    }
  });

  it('uses the same stage selection for the prompt, OpenCode availability check and live HTTP registry', async () => {
    const workspace = new Workspace(memoryPersistence());
    const fake = new FakeAgents();
    const runtime = new SessionRuntime(workspace, { opencode: fake.adapter() }, mkdtempSync(join(tmpdir(), 'kestrel-session-tools-')));
    await turnFactoriesOn(runtime);
    const stage = vi.spyOn(runtime.workflowRunner, 'isStage').mockReturnValue(true);
    const session = await runtime.start({ agent: 'opencode', projectId: null, permission: 'readonly', prompt: 'Check the work', roleRun: verifier.roleRun });
    await quiesce(workspace, fake);
    stage.mockRestore();
    const options = fake.starts[0]!.options;
    expect(options.instruction).toContain('verify_report');
    expect(options.instruction).not.toContain('stage_report');
    expect(options.sessionTools).toEqual(['move_to_project', 'handoff', 'verify_report', 'factory_request']);
    const registered = () => {
      const { omit } = runtime.toolsFor(session.id)!;
      return KESTREL_TOOLS.filter((name) => !omit.includes(name));
    };
    const tools = registered();
    expect(tools).toEqual(expectedTools(options));
    expect(tools).toEqual(expect.arrayContaining(['verify_report', 'factory_request', 'browser_read', 'sim_screenshot']));
    for (const name of ['stage_report', 'post_review', 'job_report', 'browser_click', 'sim_tap']) expect(tools).not.toContain(name);
    const ordinary = await runtime.start({ agent: 'opencode', projectId: null, permission: 'readonly', prompt: 'Ask another factory' });
    await quiesce(workspace, fake);
    expect(fake.starts[1]!.options.instruction).toContain('factory_request');
    expect(expectedTools(fake.starts[1]!.options)).toContain('factory_request');
    expect(runtime.toolsFor(ordinary.id)!.omit).not.toContain('factory_request');
    await runtime.agentBook.setFactories(false);
    expect(registered()).not.toContain('factory_request');
    expect(registered()).toContain('verify_report');
  });
});
