export type McpAction = 'Import' | 'Enable' | 'Disable' | 'Remove';

export const MCP_ACTIONS: Record<McpAction, { scope: string; accepts: (enabled: boolean | null) => boolean }> = {
  Import: { scope: 'Import keeps the server enabled in projects where its source was enabled.', accepts: enabled => enabled === null },
  Enable: { scope: 'Enable for sessions using app defaults, including reviews and sessions without a project. Custom project settings are preserved.', accepts: enabled => enabled === false },
  Disable: { scope: 'Applies to enabled Kestrel servers.', accepts: enabled => enabled === true },
  Remove: { scope: 'Only servers in Kestrel can be removed.', accepts: enabled => enabled !== null },
};

export function availableName(base: string, occupied: ReadonlySet<string>): string {
  let name = base;
  for (let number = 2; occupied.has(name); number++) {
    const suffix = '-' + number;
    name = base.slice(0, 64 - suffix.length) + suffix;
  }
  return name;
}

export async function runMcpRows<T>(rows: readonly T[], action: (row: T) => Promise<void>) {
  const failures: { row: T; error: unknown }[] = [];
  for (const row of rows) {
    try {
      await action(row);
    } catch (error) {
      failures.push({ row, error });
    }
  }
  return failures;
}
