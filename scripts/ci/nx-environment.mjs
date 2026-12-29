// What a cached Nx result depends on besides files: a `runtime` input in nx.json, so Nx hashes what this prints.
// Two jobs share a result only when it is the same. It says nothing about the machine or the pipeline, or merge
// requests could never reuse what main stored, and it never prints a credential.
import { readFileSync } from 'node:fs';

/** Settings a compiler, bundler or test run reads. CI_JOB_IMAGE stands for the tools in the job's image. */
const SETTINGS = ['CI', 'CI_JOB_IMAGE', 'LANG', 'LC_ALL', 'NODE_ENV', 'NODE_OPTIONS', 'TZ'];

export function environment(env, system) {
  return JSON.stringify({ ...system, env: SETTINGS.map(name => [name, env[name] ?? null]) });
}

function osRelease() {
  try {
    return readFileSync('/etc/os-release', 'utf8');
  } catch {
    return null; // macOS and Windows have none; the platform says enough there
  }
}

if (import.meta.main) {
  console.log(environment(process.env, {
    node: process.version, platform: process.platform, arch: process.arch, os: osRelease(),
  }));
}
