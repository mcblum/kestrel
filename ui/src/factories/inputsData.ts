import { useEffect } from 'react';
// What comes into a factory, as Settings → Factories → Inputs and a workflow's page read it (server workflows/inputs/,
// shared/factory-inputs.ts). The switches are part of the workflows' view, held once in the store's `workflows` slice;
// each factory's inputs as words are part of the factories' view (`inputs` of each factory). A factory's addresses as set
// or not set, what was dropped and what was refused come from `GET /api/factories/:id/inputs` through `useResource`,
// asked again when the factory changes. An address is answered once, by the action that makes or rotates it, and is never
// held.
import { INPUTS_OFF, type InputSwitches, type SwitchedInputKind } from '@kestrel/agent-contract/shared/workflow-input';
import type { FactoryInputsState, FactoryInputSummary } from '@kestrel/server/factories';
import { ready, type Sourced } from '@kestrel/agent-contract/shared/sourced';
import { useResource } from '../data/resources.ts';
import { act, call, useApp } from '../store.ts';

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const factoryPath = (id: string, what: string) => `/api/factories/${encodeURIComponent(id)}/${what}`;

export const useInputSwitches = (): InputSwitches => useApp((s) => s.workflows?.inputs ?? INPUTS_OFF);
export const setInputSwitch = (kind: SwitchedInputKind, on: boolean): Promise<InputSwitches | undefined> => act(() => call<InputSwitches>(`/api/workflow-inputs/${kind}`, json('PUT', { on })));

const NO_INPUTS: readonly FactoryInputSummary[] = [];
/** A factory's inputs as words, from the factories' view. */
export const useFactoryInputList = (factory: string | null | undefined): readonly FactoryInputSummary[] =>
  useApp((s) => s.factories?.factories.find((f) => f.id === factory)?.inputs ?? NO_INPUTS);

const asInputs = (raw: unknown): Sourced<FactoryInputsState> => ready(raw as FactoryInputsState);

/** A factory's inputs with its addresses as set or not set; asked again when its inputs or the switches change. */
export function useFactoryInputs(factory: string, inputs: readonly FactoryInputSummary[]): { state: FactoryInputsState | null; refresh: () => Promise<void> } {
  const switches = useInputSwitches();
  const { value, refresh } = useResource(factoryPath(factory, 'inputs'), asInputs, `${JSON.stringify(inputs)}|${JSON.stringify(switches)}`, undefined, true);
  const collecting = inputs.some((input) => input.collect);
  useEffect(() => {
    if (!collecting) return;
    const timer = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(timer);
  }, [collecting, refresh]);
  return { state: value.state === 'ready' ? value.value : null, refresh };
}

export interface HookMade {
  input: string;
  address: string;
}

export interface HookChange {
  name?: string;
  on?: boolean;
  pin?: { workflow: string; project: string | null; options?: Record<string, unknown> } | null;
  signature?: string;
  dedupe?: string;
  signing?: string | null;
  collect?: string | null;
}

export const makeHook = (factory: string, opts: HookChange & { name: string }): Promise<HookMade | undefined> => act(() => call<HookMade>(factoryPath(factory, 'hooks'), json('POST', opts)));
export const rotateHook = (factory: string, input: string): Promise<HookMade | undefined> => act(() => call<HookMade>(factoryPath(factory, `hooks/${encodeURIComponent(input)}/rotate`), json('POST', {})));
export const setHookOptions = (factory: string, input: string, change: HookChange): Promise<unknown> => act(() => call(factoryPath(factory, `hooks/${encodeURIComponent(input)}`), json('PUT', change)));
export const removeInput = (factory: string, input: string): Promise<unknown> => act(() => call(factoryPath(factory, `inputs/${encodeURIComponent(input)}`), { method: 'DELETE' }));

/** Turns one input on or off, and changes nothing else about it, as it is on the server now. */
export function setInputOn(factory: string, input: Pick<FactoryInputSummary, 'id'>, on: boolean): Promise<unknown> {
  return act(() => call(factoryPath(factory, `inputs/${encodeURIComponent(input.id)}`), json('PATCH', { on })));
}
