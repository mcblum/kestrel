// Semantic versions (semver.org 2.0.0): parse, write back and order. Generic: no project's own scheme. A version is
// `major.minor.patch`, with an optional prerelease (`-beta.4`) and build metadata (`+abc`), which ordering ignores.

import { accept, refuse, type Result } from './result.ts';

export type Identifier = string | number;

export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** Dot-separated prerelease identifiers; numeric ones as numbers. Empty for a release. */
  readonly prerelease: readonly Identifier[];
  readonly build: readonly string[];
}

/** A release line: the versions that share a major and minor. */
export interface LineNumbers {
  readonly major: number;
  readonly minor: number;
}

export const VERSION_MAX = 256;
const NUMBER = '0|[1-9]\\d*';
const PRE_ID = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const SEMVER = new RegExp(`^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${PRE_ID}(?:\\.${PRE_ID})*))?(?:\\+([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$`);

const notVersion = (text: string): string => `"${text}" is not a version. Write it as major.minor.patch, such as 1.4.0 or 1.5.0-beta.2, with no "v" in front.`;

/** The version `text` names, or why it is not one. */
export function parseVersion(text: string): Result<Version> {
  if (typeof text !== 'string') return refuse('A version must be text, such as 1.4.0.');
  if (text.length > VERSION_MAX) return refuse(`A version can be at most ${VERSION_MAX} characters.`);
  const m = SEMVER.exec(text);
  if (!m) return refuse(notVersion(text));
  const [major, minor, patch] = [m[1], m[2], m[3]].map(Number) as [number, number, number];
  const prerelease = m[4] ? m[4].split('.').map(id => (/^\d+$/.test(id) ? Number(id) : id)) : [];
  if (![major, minor, patch, ...prerelease.filter(id => typeof id === 'number')].every(n => Number.isSafeInteger(n))) {
    return refuse(`"${text}" has a number too large to compare exactly.`);
  }
  return accept({ major, minor, patch, prerelease, build: m[5] ? m[5].split('.') : [] });
}

export function formatVersion(v: Version): string {
  const pre = v.prerelease.length ? `-${v.prerelease.join('.')}` : '';
  const build = v.build.length ? `+${v.build.join('.')}` : '';
  return `${v.major}.${v.minor}.${v.patch}${pre}${build}`;
}

const sign = (n: number): -1 | 0 | 1 => (n < 0 ? -1 : n > 0 ? 1 : 0);

function compareIdentifiers(a: Identifier, b: Identifier): -1 | 0 | 1 {
  if (typeof a === 'number' && typeof b === 'number') return sign(a - b);
  if (typeof a === 'number') return -1;
  if (typeof b === 'number') return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Semver precedence: -1 when `a` is older, 1 when newer, 0 when the same (build metadata is ignored). */
export function compareVersions(a: Version, b: Version): -1 | 0 | 1 {
  const core = sign(a.major - b.major) || sign(a.minor - b.minor) || sign(a.patch - b.patch);
  if (core) return core;
  if (!a.prerelease.length || !b.prerelease.length) return sign(b.prerelease.length - a.prerelease.length);
  for (let i = 0; i < Math.min(a.prerelease.length, b.prerelease.length); i += 1) {
    const c = compareIdentifiers(a.prerelease[i]!, b.prerelease[i]!);
    if (c) return c;
  }
  return sign(a.prerelease.length - b.prerelease.length);
}

/** A prerelease of the form `label` or `label.n` (`beta`, `beta.4`), the form next versions are proposed in; else null. */
export function prereleaseOf(v: Version): { readonly label: string; readonly number: number | null } | null {
  const [label, n, ...rest] = v.prerelease;
  if (typeof label !== 'string' || rest.length) return null;
  if (n === undefined) return { label, number: null };
  return typeof n === 'number' ? { label, number: n } : null;
}

/** Whether `v` is a version of the line. */
export const sameLine = (v: Version, line: LineNumbers): boolean => v.major === line.major && v.minor === line.minor;

/** The release `v` is a prerelease of (`1.0.0-rc.1` → `1.0.0`), or `v` itself without build metadata. */
export const releaseOf = (v: Version): Version => ({ major: v.major, minor: v.minor, patch: v.patch, prerelease: [], build: [] });
