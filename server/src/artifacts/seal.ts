// How an artifact's bytes are sealed (docs/designs/kestrel-artifacts.md, section 5). Node's crypto only.
//
// - Each version has its own content key: 32 random bytes, used for that version alone.
// - Its bytes are cut into 4 MiB pieces, each sealed with AES-256-GCM under the content key. The nonce is the piece's
//   number (safe because a key seals one version only), and the bound header names the artifact, the version, the
//   piece's number and how many there are, so a piece cannot be moved, reordered or dropped unnoticed.
// - The content key is kept only wrapped under this computer's artifacts key (artifacts/key.ts), AES-256-GCM with a
//   random nonce and a header naming the artifact and the version.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const WRAP_FORMAT = 1;

export const newContentKey = (): Buffer => randomBytes(KEY_BYTES);

/** The piece's number as the nonce: 12 bytes, the number in the last four. */
function chunkNonce(index: number): Buffer {
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) throw new Error('a piece number is out of range');
  const nonce = Buffer.alloc(NONCE_BYTES);
  nonce.writeUInt32BE(index, NONCE_BYTES - 4);
  return nonce;
}

/** What each piece is bound to: the artifact, the version, its number and how many there are. */
export const chunkHeader = (artifactId: string, versionId: string, index: number, count: number): Buffer =>
  Buffer.from(`kestrel-artifact-chunk|1|${artifactId}|${versionId}|${index}|${count}`, 'utf8');

/** One piece sealed: its ciphertext, then the tag. */
export function sealChunk(key: Buffer, artifactId: string, versionId: string, index: number, count: number, plain: Buffer): Buffer {
  if (key.length !== KEY_BYTES) throw new Error('a content key is not 32 bytes');
  const cipher = createCipheriv('aes-256-gcm', key, chunkNonce(index));
  cipher.setAAD(chunkHeader(artifactId, versionId, index, count));
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

/** Opens what `sealChunk` made; throws when the key, the header or a byte is wrong. */
export function openChunk(key: Buffer, artifactId: string, versionId: string, index: number, count: number, sealed: Buffer): Buffer {
  if (sealed.length < TAG_BYTES) throw new Error('a piece is too short');
  const decipher = createDecipheriv('aes-256-gcm', key, chunkNonce(index));
  decipher.setAAD(chunkHeader(artifactId, versionId, index, count));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
}

const wrapHeader = (artifactId: string, versionId: string): Buffer => Buffer.from(`kestrel-artifact-key|1|${artifactId}|${versionId}`, 'utf8');

/** A content key wrapped under the artifacts key, as text for the database: format, nonce, tag and ciphertext. */
export function wrapContentKey(artifactsKey: Buffer, artifactId: string, versionId: string, contentKey: Buffer): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', artifactsKey, nonce);
  cipher.setAAD(wrapHeader(artifactId, versionId));
  const body = Buffer.concat([cipher.update(contentKey), cipher.final()]);
  return Buffer.concat([Buffer.from([WRAP_FORMAT]), nonce, cipher.getAuthTag(), body]).toString('base64');
}

/** The content key out of what `wrapContentKey` made; throws when it is not this computer's or was changed. */
export function unwrapContentKey(artifactsKey: Buffer, artifactId: string, versionId: string, wrapped: string): Buffer {
  const raw = Buffer.from(wrapped, 'base64');
  if (raw.length !== 1 + NONCE_BYTES + TAG_BYTES + KEY_BYTES || raw[0] !== WRAP_FORMAT) throw new Error('a wrapped key has the wrong shape');
  const decipher = createDecipheriv('aes-256-gcm', artifactsKey, raw.subarray(1, 1 + NONCE_BYTES));
  decipher.setAAD(wrapHeader(artifactId, versionId));
  decipher.setAuthTag(raw.subarray(1 + NONCE_BYTES, 1 + NONCE_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(raw.subarray(1 + NONCE_BYTES + TAG_BYTES)), decipher.final()]);
}

/** Null when sealing works in this runtime; otherwise what failed (connect/crypto-check.ts asks it). */
export function artifactSealingProblem(): string | null {
  const key = newContentKey();
  const plain = Buffer.from('artifact');
  const sealed = sealChunk(key, 'a', 'v', 0, 1, plain);
  if (!openChunk(key, 'a', 'v', 0, 1, sealed).equals(plain)) return 'an artifact piece did not open to what was sealed';
  const outer = randomBytes(KEY_BYTES);
  if (!unwrapContentKey(outer, 'a', 'v', wrapContentKey(outer, 'a', 'v', key)).equals(key)) return 'an artifact key did not unwrap';
  return null;
}
