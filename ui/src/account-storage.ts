/** Keep the original window's storage keys, and give additional stores their own namespace. */
export function accountStorageKey(key: string): string {
  const store = globalThis.window?.kestrelShell?.launch?.accountStore;
  return store ? `kestrel.account.${store}.${key}` : key;
}
