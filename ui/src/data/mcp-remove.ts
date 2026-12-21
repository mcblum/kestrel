// Remove on an MCP server's page or a list's bulk Remove, here or on another computer: true once the server answered the DELETE (204, which
// `call` gives as undefined, or 200 when its values could not be deleted yet), false when it refused, whose reason
// `act` has already shown. A removal whose values are left is said (`say`): the server is gone and they are deleted on
// a later try. Pure, so tests import it.
type Call = (path: string, init?: RequestInit) => Promise<unknown>;
type Act = <T>(work: () => Promise<T>) => Promise<T | undefined>;

/** What a DELETE answered: nothing, or that the server's values are left for a later try, in words. */
export function valuesLeftOf(answer: unknown): string | null {
  return answer && typeof answer === 'object' && (answer as { valuesLeft?: unknown }).valuesLeft === true && typeof (answer as { message?: unknown }).message === 'string'
    ? (answer as { message: string }).message : null;
}

/** One row of a list's bulk Remove (this computer's or another's): the DELETE, and what to say when values are left. */
export async function deleteServer(call: Call, path: string, name: string): Promise<string | null> {
  return valuesLeftOf(await call(`${path}/${encodeURIComponent(name)}`, { method: 'DELETE' }));
}

export async function removeServer(path: string, name: string, deps: { call: Call; act: Act; say: (text: string) => void }): Promise<boolean> {
  return (await deps.act(async () => {
    const left = await deleteServer(deps.call, path, name);
    if (left) deps.say(left);
    return true;
  })) === true;
}
