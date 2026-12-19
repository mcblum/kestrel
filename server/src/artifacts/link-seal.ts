// The cryptography of a public link (docs/designs/kestrel-artifacts.md, section 15). Node's crypto only, checked in
// connect/crypto-check.ts.
//
// - A link id is 16 random bytes and a link key 32, both base64url; the key is only ever after `#` in the address.
// - The link card is sealed under the link key: AES-256-GCM, a random 12-byte nonce, the additional data
//   `utf8("kestrel-artifact-link|1|<link id>")`, stored as the format byte 1, the nonce, the tag, then the ciphertext.
// - On this computer the link key is kept wrapped under the artifacts key (artifacts/key.ts), so the database never
//   holds it in the clear. The wrap is deterministic (its nonce an HMAC of the link id under the artifacts key), which
//   is safe because each link id has one key, and it makes every copy of one link the same text, so merging the field
//   and telling whether two records say the same keep working.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const CARD_FORMAT = 1;
const WRAP_PREFIX = 'w1.';

export const newLinkId = (): string => randomBytes(16).toString('base64url');
export const newLinkKey = (): string => randomBytes(KEY_BYTES).toString('base64url');

/** What a card is bound to: the link's id, so a card cannot be served under another link. */
export const linkCardHeader = (linkId: string): Buffer => Buffer.from(`kestrel-artifact-link|1|${linkId}`, 'utf8');

function linkKeyBytes(key: string): Buffer {
  const raw = Buffer.from(key, 'base64url');
  if (raw.length !== KEY_BYTES) throw new Error('a link key is not 32 bytes');
  return raw;
}

/** The card's body sealed under the link key: format byte, nonce, tag, ciphertext. */
export function sealLinkCard(key: string, linkId: string, body: string): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', linkKeyBytes(key), nonce);
  cipher.setAAD(linkCardHeader(linkId));
  const sealed = Buffer.concat([cipher.update(Buffer.from(body, 'utf8')), cipher.final()]);
  return Buffer.concat([Buffer.from([CARD_FORMAT]), nonce, cipher.getAuthTag(), sealed]);
}

/** Opens what `sealLinkCard` made; throws when the key, the link id or a byte is wrong. */
export function openLinkCard(key: string, linkId: string, sealed: Buffer): string {
  if (sealed.length < 1 + NONCE_BYTES + TAG_BYTES || sealed[0] !== CARD_FORMAT) throw new Error('a link card has the wrong shape');
  const decipher = createDecipheriv('aes-256-gcm', linkKeyBytes(key), sealed.subarray(1, 1 + NONCE_BYTES));
  decipher.setAAD(linkCardHeader(linkId));
  decipher.setAuthTag(sealed.subarray(1 + NONCE_BYTES, 1 + NONCE_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(sealed.subarray(1 + NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
}

const wrapHeader = (artifactId: string, linkId: string): Buffer => Buffer.from(`kestrel-artifact-link-key|1|${artifactId}|${linkId}`, 'utf8');

/** The link key wrapped under this computer's artifacts key, for the record kept here. Deterministic (see above). */
export function wrapLinkKey(artifactsKey: Buffer, artifactId: string, linkId: string, key: string): string {
  const nonce = createHmac('sha256', artifactsKey).update(`kestrel-artifact-link-nonce|${artifactId}|${linkId}`).digest().subarray(0, NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', artifactsKey, nonce);
  cipher.setAAD(wrapHeader(artifactId, linkId));
  const body = Buffer.concat([cipher.update(linkKeyBytes(key)), cipher.final()]);
  return WRAP_PREFIX + Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url');
}

/** Whether a field's key is the wrapped form kept here (else it is a link key in the clear, from the account). */
export const isWrappedLinkKey = (text: string): boolean => text.startsWith(WRAP_PREFIX);

/** The link key out of what `wrapLinkKey` made; throws when it is not this computer's or was changed. */
export function unwrapLinkKey(artifactsKey: Buffer, artifactId: string, linkId: string, wrapped: string): string {
  if (!isWrappedLinkKey(wrapped)) throw new Error('a link key is not wrapped');
  const raw = Buffer.from(wrapped.slice(WRAP_PREFIX.length), 'base64url');
  if (raw.length !== NONCE_BYTES + TAG_BYTES + KEY_BYTES) throw new Error('a wrapped link key has the wrong shape');
  const decipher = createDecipheriv('aes-256-gcm', artifactsKey, raw.subarray(0, NONCE_BYTES));
  decipher.setAAD(wrapHeader(artifactId, linkId));
  decipher.setAuthTag(raw.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(raw.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('base64url');
}

/** Null when a link's sealing works in this runtime; otherwise what failed (connect/crypto-check.ts asks it). */
export function linkSealingProblem(): string | null {
  const id = newLinkId();
  const key = newLinkKey();
  if (openLinkCard(key, id, sealLinkCard(key, id, '{"v":1}')) !== '{"v":1}') return 'a link card did not open to what was sealed';
  const outer = randomBytes(KEY_BYTES);
  if (unwrapLinkKey(outer, 'a', id, wrapLinkKey(outer, 'a', id, key)) !== key) return 'a link key did not unwrap';
  return null;
}
