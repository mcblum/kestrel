// The incoming hook's frames (Factories design, section 7; the service's contract, as its session sent it on
// 2026-12-10). What a sender POSTs reaches the service in the clear, is sealed there to the account's hook key at once,
// and only the sealed frame is kept. Here, on a computer of the keyring, a frame is opened and its sender's signature
// checked. Nothing is written here: X25519, HKDF-SHA256, AES-256-GCM, HMAC-SHA256 and SHA-256 are Node's crypto
// (OpenSSL, or BoringSSL under Electron; connect/crypto-check.ts holds Electron's Node to having them).
//
//   shared = X25519(e.priv, hookKey.pub)
//   k      = HKDF-SHA256(shared, salt = e.pub ‖ hookKey.pub, info = "kestrel-connect hook v1|<hook>|<frame>|<key id>", 32)
//   c‖tag  = AES-256-GCM(k, nonce = 12 zero bytes, plaintext, aad = "hook|<hook>|<frame>|<key id>")
//   sealed = b64u(0x01 ‖ e.pub ‖ c ‖ tag)
//   plaintext = JSON { v: 1, hook, frame, receivedAt, headers: [[name, value]…], body: b64u(raw body) }
//
// Nothing of a frame is logged or kept: what opens here goes to the intake as an arrival, bounded, and no further.
import { createCipheriv, createDecipheriv, createHash, createHmac, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { x25519FromRaw } from './account-key.ts';
import { createPublicKey } from 'node:crypto';

const VERSION = 0x01;
const KEY_BYTES = 32;
const TAG_BYTES = 16;
const NONCE = Buffer.alloc(12);
const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex');

/** The account's hook key: its id, and the raw X25519 halves. The private half never leaves a computer unsealed. */
export interface HookKeyPair {
  keyId: string;
  publicKey: Buffer;
  privateKey: Buffer;
}

/** A frame opened: who it is for and what came, the body as its raw bytes. */
export interface OpenedFrame {
  hook: string;
  frame: string;
  receivedAt: number;
  headers: [string, string][];
  body: Buffer;
}

export const b64u = (bytes: Buffer): string => bytes.toString('base64url');
const fromB64u = (text: string): Buffer => Buffer.from(text, 'base64url');

/** A new hook key: an X25519 pair, and a key id the frames sealed to it name. */
export function newHookKey(): HookKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const pub = publicKey.export({ format: 'jwk' }).x!;
  const priv = privateKey.export({ format: 'jwk' }).d!;
  return { keyId: b64u(randomBytes(12)), publicKey: fromB64u(pub), privateKey: fromB64u(priv) };
}

const publicOf = (raw: Buffer) => createPublicKey({ key: Buffer.concat([X25519_SPKI, raw]), format: 'der', type: 'spki' });
const info = (hook: string, frame: string, keyId: string) => Buffer.from(`kestrel-connect hook v1|${hook}|${frame}|${keyId}`, 'utf8');
const aad = (hook: string, frame: string, keyId: string) => Buffer.from(`hook|${hook}|${frame}|${keyId}`, 'utf8');
const derive = (shared: Buffer, ephemeral: Buffer, hookPublic: Buffer, hook: string, frame: string, keyId: string): Buffer =>
  Buffer.from(hkdfSync('sha256', shared, Buffer.concat([ephemeral, hookPublic]), info(hook, frame, keyId), KEY_BYTES));

/**
 * Opens a sealed frame with the hook key it was sealed to. Throws (and nothing of the frame is said) when it is not one:
 * the wrong version, the wrong key, a changed byte, or a plaintext that names another hook or frame.
 */
export function openHookFrame(sealed: string, key: HookKeyPair, hook: string, frame: string): OpenedFrame {
  const bytes = fromB64u(sealed);
  if (bytes.length < 1 + KEY_BYTES + TAG_BYTES || bytes[0] !== VERSION) throw new Error('not a hook frame');
  const ephemeral = bytes.subarray(1, 1 + KEY_BYTES);
  const text = bytes.subarray(1 + KEY_BYTES, bytes.length - TAG_BYTES);
  const tag = bytes.subarray(bytes.length - TAG_BYTES);
  const mine = x25519FromRaw(key.privateKey);
  const shared = diffieHellman({ privateKey: mine.privateKey, publicKey: publicOf(ephemeral) });
  const k = derive(shared, ephemeral, mine.publicRaw, hook, frame, key.keyId);
  const decipher = createDecipheriv('aes-256-gcm', k, NONCE, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad(hook, frame, key.keyId));
  decipher.setAuthTag(tag);
  const plain = JSON.parse(Buffer.concat([decipher.update(text), decipher.final()]).toString('utf8')) as Record<string, unknown>;
  if (plain.v !== 1 || plain.hook !== hook || plain.frame !== frame || typeof plain.receivedAt !== 'number' || typeof plain.body !== 'string' || !Array.isArray(plain.headers)) throw new Error('not a hook frame');
  const headers = plain.headers.flatMap((h): [string, string][] => (Array.isArray(h) && typeof h[0] === 'string' && typeof h[1] === 'string' ? [[h[0].toLowerCase(), h[1]]] : []));
  return { hook, frame, receivedAt: plain.receivedAt, headers, body: fromB64u(plain.body) };
}

/** The service's side of sealing, for the fakes and the tests (connect-fakes.ts): never called by the app. */
export function sealHookFrame(publicKey: Buffer, keyId: string, hook: string, frame: string, what: { receivedAt: number; headers: [string, string][]; body: Buffer }): string {
  const { publicKey: ePub, privateKey: ePriv } = generateKeyPairSync('x25519');
  const ephemeral = fromB64u(ePub.export({ format: 'jwk' }).x!);
  const shared = diffieHellman({ privateKey: ePriv, publicKey: publicOf(publicKey) });
  const k = derive(shared, ephemeral, publicKey, hook, frame, keyId);
  const cipher = createCipheriv('aes-256-gcm', k, NONCE, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(hook, frame, keyId));
  const plain = Buffer.from(JSON.stringify({ v: 1, hook, frame, receivedAt: what.receivedAt, headers: what.headers, body: b64u(what.body) }), 'utf8');
  return b64u(Buffer.concat([Buffer.from([VERSION]), ephemeral, cipher.update(plain), cipher.final(), cipher.getAuthTag()]));
}

// ---- the hook's own secret, and the sender's signature -----------------------------------------------------------------

/** A hook's id and the secret in its address: 22 and 32 characters of base64url, as the service takes them. */
export const newHookId = (): string => b64u(randomBytes(16));
export const newHookSecret = (): string => b64u(randomBytes(24));
/** What the service holds of the address's secret: its SHA-256, base64url. */
export const secretHash = (secret: string): string => b64u(createHash('sha256').update(secret, 'utf8').digest());

/**
 * Whether a header carries an HMAC-SHA256 of the raw body under the secret: hex or base64, with or without a
 * "sha256=" prefix (the common ways senders write it), compared in constant time. No header, no match.
 */
export function signatureMatches(body: Buffer, secret: string, header: string | null): boolean {
  if (!header) return false;
  const given = header.trim().replace(/^sha256=/i, '');
  const mac = createHmac('sha256', secret).update(body).digest();
  const candidates = [/^[0-9a-f]{64}$/i.test(given) ? Buffer.from(given, 'hex') : null, /^[A-Za-z0-9+/_-]{43}=?$/.test(given) ? Buffer.from(given.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : null];
  return candidates.some((c) => c !== null && c.length === mac.length && timingSafeEqual(c, mac));
}

/** The value a JSON pointer names in a body, as text, or null where it names nothing a key can be made of. */
export function pointerValue(body: unknown, pointer: string): string | null {
  let at: unknown = body;
  for (const raw of pointer.split('/').slice(1)) {
    const part = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (typeof at !== 'object' || at === null) return null;
    at = Array.isArray(at) ? at[Number(part)] : (at as Record<string, unknown>)[part];
  }
  return typeof at === 'string' || typeof at === 'number' || typeof at === 'boolean' ? String(at).slice(0, 200) : null;
}
