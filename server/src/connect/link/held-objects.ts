// The service's plain object store, typed (the service's ARCHITECTURE.md, "Held objects (the contract)"; the client's
// side in docs/designs/kestrel-connect.md, "Artifacts held on Kestrel Connect"):
// the sealed pieces of an artifact's versions, kept as files by opaque id. Nothing is opened in this file; the bytes
// go up and come down exactly as they were sealed on this computer. Not in the change feed, no key generation: the
// artifact's held record is what says which objects make a version.
import type { ServiceMethod } from './service.ts';
import { ServiceRefusal } from './service.ts';
import type { ServiceCall } from './held-api.ts';

/** One call whose request or answer is raw bytes (`/held/objects/:id`), with the token and device already bound. */
export type BytesCall = (method: ServiceMethod, path: string, body?: Buffer, headers?: Record<string, string>) => Promise<Buffer | null>;

const q = encodeURIComponent;
const obj = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

export class HeldObjects {
  constructor(private readonly bytes: BytesCall, private readonly json: ServiceCall) {}

  /** Keeps one sealed piece. `project`: the project's tag, so deleting a project's held data takes its pieces too. */
  async put(id: string, body: Buffer, project: string | null): Promise<void> {
    await this.bytes('PUT', `/held/objects/${q(id)}${project ? `?project=${q(project)}` : ''}`, body, { 'Content-Type': 'application/octet-stream' });
  }

  /** One piece's bytes, or null when the service holds no object by that id. */
  async get(id: string): Promise<Buffer | null> {
    try {
      return (await this.bytes('GET', `/held/objects/${q(id)}`)) ?? Buffer.alloc(0);
    } catch (error) {
      if (error instanceof ServiceRefusal && error.status === 404) return null;
      throw error;
    }
  }

  /** Deletes one piece; one already gone is what was asked for. */
  async delete(id: string): Promise<void> {
    try {
      await this.bytes('DELETE', `/held/objects/${q(id)}`);
    } catch (error) {
      if (!(error instanceof ServiceRefusal && error.status === 404)) throw error;
    }
  }

  /** Which of these ids the service holds (at most 100 asked at a time): what an interrupted upload still has to send. */
  async existing(ids: readonly string[]): Promise<Set<string>> {
    const present = new Set<string>();
    for (let i = 0; i < ids.length; i += 100) {
      const answer = obj(await this.json('POST', '/held/objects/exists', { ids: ids.slice(i, i + 100) }));
      for (const row of Array.isArray(answer.objects) ? answer.objects : []) if (typeof obj(row).id === 'string') present.add(obj(row).id as string);
    }
    return present;
  }

  /** Deletes many at once (100 a request); an id not held is no error. */
  async deleteMany(ids: readonly string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += 100) await this.json('POST', '/held/objects/delete', { ids: ids.slice(i, i + 100) });
  }
}
