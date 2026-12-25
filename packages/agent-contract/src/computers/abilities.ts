// What a computer can do that not every computer can, for work that needs it (worker-nodes.md section 19): its system,
// and Xcode with its simulators. Published in its offers record (`can`), so another computer knows without asking, and
// named by an agent as what a task `needs`. A closed list: a word this version does not know is dropped. Pure.
import type { Platform } from '../core/platform.ts';

export const ABILITIES = ['mac', 'windows', 'linux', 'xcode'] as const;
export type Ability = (typeof ABILITIES)[number];

const ABILITY_WORDS: Readonly<Record<Ability, string>> = { mac: 'macOS', windows: 'Windows', linux: 'Linux', xcode: 'Xcode' };

export const abilitiesOf = (platform: Platform, xcode: boolean): Ability[] => [platform, ...(platform === 'mac' && xcode ? (['xcode'] as const) : [])];

/** A published or asked-for list made safe: known words, each once. Undefined when it is no list (a Kestrel from before it). */
export function asAbilities(raw: unknown): Ability[] | undefined {
  return Array.isArray(raw) ? ABILITIES.filter((a) => raw.includes(a)) : undefined;
}

/** What of `needs` a computer lacks. */
export const lacking = (needs: readonly Ability[], can: readonly Ability[]): Ability[] => needs.filter((n) => !can.includes(n));

export const abilityWords = (list: readonly Ability[]): string => list.map((a) => ABILITY_WORDS[a]).join(' and ');
