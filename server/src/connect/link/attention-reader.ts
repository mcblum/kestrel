// The only capability needed to check a saved account. This reader has no device
// identity or OIDC credentials and cannot invoke any other Connect endpoint.
export async function readAttention(baseUrl: string, token: string, fetcher: typeof fetch = fetch): Promise<boolean | null> {
  const response = await fetcher(`${baseUrl}/api/v1/attention`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
    redirect: 'error',
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`Could not check account attention (${response.status}).`);
  const body = await response.json() as { needsAttention?: unknown };
  if (typeof body.needsAttention !== 'boolean') throw new Error('Invalid account attention response.');
  return body.needsAttention;
}
