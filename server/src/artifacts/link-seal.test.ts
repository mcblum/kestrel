// A public link's cryptography (kestrel-artifacts.md, section 15): the card sealed under the link key with its link id
// bound, in the stored shape; the link key wrapped under the artifacts key, deterministically.
import { createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isWrappedLinkKey, linkSealingProblem, newLinkId, newLinkKey, openLinkCard, sealLinkCard, unwrapLinkKey, wrapLinkKey } from './link-seal.ts';
import { LINK_ID, LINK_KEY } from '@kestrel/agent-contract/shared/artifact-links';

describe('link sealing', () => {
  it('makes ids and keys of the right size, base64url', () => {
    expect(newLinkId()).toMatch(LINK_ID);
    expect(newLinkKey()).toMatch(LINK_KEY);
    expect(newLinkId()).not.toBe(newLinkId());
  });

  it('seals the card as format byte 1, nonce, tag, ciphertext, with the link id as additional data', () => {
    const id = newLinkId();
    const key = newLinkKey();
    const sealed = sealLinkCard(key, id, '{"v":1,"name":"a.md"}');
    expect(sealed[0]).toBe(1);
    // Opened exactly as the page does with WebCrypto: AES-256-GCM, the nonce after the format byte, the tag after it.
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), sealed.subarray(1, 13));
    decipher.setAAD(Buffer.from(`kestrel-artifact-link|1|${id}`, 'utf8'));
    decipher.setAuthTag(sealed.subarray(13, 29));
    expect(Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]).toString()).toBe('{"v":1,"name":"a.md"}');
    expect(openLinkCard(key, id, sealed)).toBe('{"v":1,"name":"a.md"}');
    // Two seals of one card differ (a random nonce).
    expect(sealLinkCard(key, id, 'x').equals(sealLinkCard(key, id, 'x'))).toBe(false);
  });

  it('refuses a card under another link, another key, or changed', () => {
    const id = newLinkId();
    const key = newLinkKey();
    const sealed = sealLinkCard(key, id, 'card');
    expect(() => openLinkCard(key, newLinkId(), sealed)).toThrow();
    expect(() => openLinkCard(newLinkKey(), id, sealed)).toThrow();
    const changed = Buffer.from(sealed);
    changed[changed.length - 1]! ^= 1;
    expect(() => openLinkCard(key, id, changed)).toThrow();
  });

  it('wraps a link key the same way every time, opened only with the same artifacts key, artifact and link', () => {
    const outer = randomBytes(32);
    const id = newLinkId();
    const key = newLinkKey();
    const wrapped = wrapLinkKey(outer, 'artifact-1', id, key);
    expect(isWrappedLinkKey(wrapped)).toBe(true);
    expect(isWrappedLinkKey(key)).toBe(false);
    expect(wrapLinkKey(outer, 'artifact-1', id, key)).toBe(wrapped);
    expect(wrapped).not.toContain(key);
    expect(unwrapLinkKey(outer, 'artifact-1', id, wrapped)).toBe(key);
    expect(() => unwrapLinkKey(randomBytes(32), 'artifact-1', id, wrapped)).toThrow();
    expect(() => unwrapLinkKey(outer, 'artifact-2', id, wrapped)).toThrow();
    expect(() => unwrapLinkKey(outer, 'artifact-1', newLinkId(), wrapped)).toThrow();
  });

  it('works in this runtime (connect/crypto-check.ts asks it)', () => {
    expect(linkSealingProblem()).toBeNull();
  });
});
