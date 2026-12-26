import { expect, it } from 'vitest';
import type { MachineStatus } from '../connect/machine-load.ts';
import { busyOf } from './delegate-computers.ts';

const status = (load: Partial<MachineStatus['load']>, live = true) => ({ load: { v: 1, cpu: 0.2, cores: 8, load1: null, memTotal: 100, memAvailable: 50, ...load }, at: 1, live }) as MachineStatus;

it('says how busy a computer is by its processor or its load, full when its memory is, and nothing of a silent one', () => {
  expect(busyOf(status({}))).toBe(0.2);
  expect(busyOf(status({ load1: 6 }))).toBe(0.75);
  expect(busyOf(status({ load1: 40 }))).toBe(1);
  expect(busyOf(status({ memAvailable: 5 }))).toBe(1);
  expect(busyOf(status({}, false))).toBeNull();
  expect(busyOf(null)).toBeNull();
});
