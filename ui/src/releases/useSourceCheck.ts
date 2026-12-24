// The version check and the agent's setup behind the Release lines form (release-lines-plan.md, B.13). Both work on the
// draft and save nothing. A result belongs to the exact source it was made for: an edit to that source drops it, stops
// what is still running, and an answer that comes in later is not used.
import { useEffect, useRef, useState } from 'react';
import type { ReleaseLineConfig, ReleaseSetup, SourceCheck } from '@kestrel/agent-contract/projects';
import { messageFor } from '../store.ts';
import { cancelSetup, checkSource, readSetup, startSetup } from './client.ts';
import { checkConfig, checkKey } from './settings-form.ts';

/** How often a setup under way is read, and how many reads in a row may fail before it is given up. */
export const SETUP_POLL_MS = 1_500;
const SETUP_READ_TRIES = 5;

export type Running = 'checking' | 'inspecting' | 'testing';
export interface Checked {
  key: string;
  check?: SourceCheck;
  problem?: string;
}

const CANCELLED = 'Cancelled. Your draft is unchanged.';
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export interface SourceCheckState {
  running: Running | null;
  /** What the last test of the current source found; null when there is none. */
  checked: Checked | null;
  /** The source shown is what the agent proposed. */
  proposal: boolean;
  /** What to say beside Ask agent to set up, once something was asked. */
  agentStatus: string | null;
  /** What to say in the version check's place after it was cancelled. */
  cancelled: string | null;
  /** What it found, or null when it was cancelled or the source was edited meanwhile. */
  test(config: ReleaseLineConfig, testValue?: string): Promise<Checked | null>;
  setUp(config: ReleaseLineConfig): Promise<void>;
  cancel(): void;
  /** The source was edited: nothing found so far is about it. */
  reset(): void;
}

/** `onProposal` puts the agent's source in the draft. */
export function useSourceCheck(projectId: string, onProposal: (config: ReleaseLineConfig) => void): SourceCheckState {
  const [running, setRunning] = useState<Running | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [proposal, setProposal] = useState(false);
  const [agentStatus, setAgentStatus] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState<string | null>(null);
  // The run whose answers count, and the agent's setup to end when it stops counting.
  const run = useRef(0);
  const setup = useRef<string | null>(null);
  // Ends the wait of a test that stopped counting, so whoever asked for it is not held up by its answer.
  const abandon = useRef<() => void>(() => undefined);

  const stop = () => {
    run.current += 1;
    abandon.current();
    const id = setup.current;
    setup.current = null;
    // Best effort: a setup nobody reads ends by itself too, and the draft does not wait for it.
    if (id) void cancelSetup(projectId, id).catch(() => undefined);
  };
  useEffect(() => stop, [projectId]);

  const begin = (as: Running): number => {
    stop();
    setRunning(as);
    setAgentStatus(null);
    setCancelled(null);
    return run.current;
  };

  const test = async (config: ReleaseLineConfig, testValue?: string): Promise<Checked | null> => {
    const mine = begin('checking');
    setChecked(null);
    const key = checkKey(config);
    const stopped = new Promise<null>(resolve => { abandon.current = () => resolve(null); });
    const answer: Promise<Checked> = checkSource({ projectId, config: checkConfig(config), ...(testValue ? { testValue } : {}) })
      .then(check => ({ key, check }), (error: unknown) => ({ key, problem: messageFor(error) }));
    const found = await Promise.race([answer, stopped]);
    if (!found || run.current !== mine) return null;
    setChecked(found);
    setRunning(null);
    return found;
  };

  const follow = async (mine: number, first: ReleaseSetup): Promise<ReleaseSetup | null> => {
    let now = first;
    let failed = 0;
    while (now.state === 'inspecting' || now.state === 'testing') {
      setRunning(now.state);
      await pause(SETUP_POLL_MS);
      if (run.current !== mine) return null;
      try {
        now = await readSetup(projectId, now.id);
        failed = 0;
      } catch (error) {
        failed += 1;
        // Only silence is worth asking again: a refusal (the setup is gone) is the answer.
        const status = (error as { status?: number }).status;
        if (failed >= SETUP_READ_TRIES || (status !== undefined && status < 500)) throw error;
      }
      if (run.current !== mine) return null;
    }
    return now;
  };

  const setUp = async (config: ReleaseLineConfig) => {
    const mine = begin('inspecting');
    try {
      const started = await startSetup(projectId, config);
      if (run.current !== mine) return void cancelSetup(projectId, started.id).catch(() => undefined);
      setup.current = started.id;
      const ended = await follow(mine, started);
      if (!ended) return;
      setup.current = null;
      setRunning(null);
      if (ended.state === 'cancelled') return setAgentStatus(CANCELLED);
      if (ended.state !== 'proposed' || !ended.config) return setAgentStatus(ended.reason ?? 'The agent found no version source. Your draft is unchanged.');
      onProposal(ended.config);
      setProposal(true);
      setChecked(ended.check ? { key: checkKey(ended.config), check: ended.check } : null);
      // Commands are the project's code: they run only once the person has read them and asks for the test.
      if (ended.untested) setAgentStatus('The agent proposes these commands. Read them, then choose Test setup.');
    } catch (error) {
      if (run.current !== mine) return;
      stop();
      setRunning(null);
      setAgentStatus(messageFor(error));
    }
  };

  const cancel = () => {
    const agent = running !== 'checking';
    stop();
    setRunning(null);
    if (agent) setAgentStatus(CANCELLED); else setCancelled(CANCELLED);
  };

  const reset = () => {
    stop();
    setRunning(null);
    setChecked(null);
    setProposal(false);
    setAgentStatus(null);
    setCancelled(null);
  };

  return { running, checked, proposal, agentStatus, cancelled, test, setUp, cancel, reset };
}
