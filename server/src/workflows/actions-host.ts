// What the workflow runner asks of the rest of Kestrel, for a runner that carries only action stages (a test of the pull
// request run, which has no sessions to start): every session, command and gate is refused with the reason, and
// nothing is told, since such runs are quiet.
import { Refused } from '@kestrel/agent-contract/refused';
import { LOCAL_RUN_MACHINE } from '../shared/account-runs.ts';
import type { WorkflowHost } from './runner.ts';

const NOT_HERE = 'This runner carries out only action stages.';

export function actionsOnlyHost(): WorkflowHost {
  const refuse = async (): Promise<never> => {
    throw new Refused(NOT_HERE);
  };
  return {
    now: () => Date.now(),
    machine: () => LOCAL_RUN_MACHINE,
    leadOf: refuse,
    startStage: refuse,
    startLead: refuse,
    projectFor: async () => null,
    sendTurn: refuse,
    stopTurn: async () => undefined,
    working: () => false,
    folderOf: async () => null,
    runCommand: async () => ({ code: 127, synthetic: true, output: NOT_HERE }),
    raiseGate: refuse,
    raiseOptions: refuse,
    closeGates: async () => undefined,
    tellLead: async () => undefined,
    takeClaims: () => null,
    isVerify: async () => false,
    askOf: async () => null,
    showDesign: async () => null,
    showClaims: async () => '',
  };
}
