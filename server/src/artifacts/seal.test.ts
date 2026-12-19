// How an artifact's pieces and content keys are sealed (artifacts/seal.ts).
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { artifactSealingProblem, newContentKey, openChunk, sealChunk, unwrapContentKey, wrapContentKey } from './seal.ts';
import { connectCryptoProblem } from '../connect/crypto-check.ts';

describe('artifact pieces', () => {
  it('open to what was sealed', () => {
    const key = newContentKey();
    const plain = Buffer.from('release checks passed');
    const sealed = sealChunk(key, 'art', 'ver', 0, 2, plain);
    expect(sealed.includes(plain)).toBe(false);
    expect(openChunk(key, 'art', 'ver', 0, 2, sealed)).toEqual(plain);
  });

  it('cannot be moved to another place, version or artifact, or the count changed', () => {
    const key = newContentKey();
    const sealed = sealChunk(key, 'art', 'ver', 1, 3, Buffer.from('middle'));
    expect(() => openChunk(key, 'art', 'ver', 0, 3, sealed)).toThrow();
    expect(() => openChunk(key, 'art', 'ver', 1, 2, sealed)).toThrow();
    expect(() => openChunk(key, 'art', 'other', 1, 3, sealed)).toThrow();
    expect(() => openChunk(key, 'other', 'ver', 1, 3, sealed)).toThrow();
    expect(() => openChunk(newContentKey(), 'art', 'ver', 1, 3, sealed)).toThrow();
    const changed = Buffer.from(sealed);
    changed[0] = changed[0]! ^ 1;
    expect(() => openChunk(key, 'art', 'ver', 1, 3, changed)).toThrow();
  });
});

describe('content keys', () => {
  it('are kept only wrapped, and unwrap only under the same key, artifact and version', () => {
    const outer = randomBytes(32);
    const key = newContentKey();
    const wrapped = wrapContentKey(outer, 'art', 'ver', key);
    expect(Buffer.from(wrapped, 'base64').includes(key)).toBe(false);
    expect(unwrapContentKey(outer, 'art', 'ver', wrapped)).toEqual(key);
    expect(() => unwrapContentKey(randomBytes(32), 'art', 'ver', wrapped)).toThrow();
    expect(() => unwrapContentKey(outer, 'art', 'other', wrapped)).toThrow();
  });

  it('are part of the cryptography check the app runs once', () => {
    expect(artifactSealingProblem()).toBeNull();
    expect(connectCryptoProblem()).toBeNull();
  });
});
