// @kestrel/held: the one funnel for every operation on an item one computer of the account holds (funnel.ts), and
// how the account's computers are found in it (computers.ts). Pure: no Node I/O, and no dependency on the server or
// UI; the server gives it a port to the other computers. scripts/ci/check-provider-boundaries.mjs keeps it so.
export { HeldFailed, HeldFunnel, NotAnswered, refusalOf, type Attempted, type CarryOut, type FindHolder, type FunnelOptions, type HeldAnswer, type HeldPort, type Holder, type PerformOptions } from './funnel.ts';
export { registerComputers } from './computers.ts';
