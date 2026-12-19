// The service's public links, typed (docs/designs/kestrel-artifacts.md, section 15; the service's ARCHITECTURE.md,
// "Public links", is the exact contract). A device of the account writes, reads and deletes one link: the link card
// sealed under the link key (never opened here or there), the ids of the objects it may serve, its expiry, the project's
// tag and a revision. The key never leaves this computer except after `#` in the address the user copies.
import { ServiceRefusal } from './service.ts';
import type { ServiceCall } from './held-api.ts';

const q = encodeURIComponent;
const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

/** One link as it is written. */
export interface LinkWrite {
  /** The sealed card: format byte, nonce, tag, ciphertext. */
  card: Buffer;
  /** Every object id of the card: the only objects the public may fetch through it. */
  objects: readonly string[];
  /** When the service deletes it itself (ms), or null for never. */
  expiresAt: number | null;
  /** The project's tag, so deleting a project's held data takes its links too. */
  project: string | null;
  /** A tag of the card's body, so a computer can tell the service's card is behind without opening it. */
  revision: string;
}

/** What the service says of a link it holds: its revision and expiry only. */
export interface LinkHeld {
  revision: string;
  expiresAt: number | null;
}

export class HeldLinks {
  constructor(private readonly json: ServiceCall) {}

  async put(id: string, link: LinkWrite): Promise<void> {
    await this.json('PUT', `/held/links/${q(id)}`, { card: link.card.toString('base64'), objects: [...link.objects], expiresAt: link.expiresAt, project: link.project, revision: link.revision });
  }

  /** The link's revision and expiry, or null when the service holds no live link by that id. */
  async get(id: string): Promise<LinkHeld | null> {
    try {
      const answer = obj(await this.json('GET', `/held/links/${q(id)}`));
      const link = obj(answer.link ?? answer);
      return typeof link.revision === 'string' ? { revision: link.revision, expiresAt: typeof link.expiresAt === 'number' ? link.expiresAt : null } : null;
    } catch (error) {
      if (error instanceof ServiceRefusal && error.status === 404) return null;
      throw error;
    }
  }

  /** Takes the link down; one already gone is what was asked for. */
  async delete(id: string): Promise<void> {
    try {
      await this.json('DELETE', `/held/links/${q(id)}`);
    } catch (error) {
      if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
    }
  }
}
