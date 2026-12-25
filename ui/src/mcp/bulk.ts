// Doing one thing to several MCP servers of a list, and the free name a copy gets. Pure, so tests import it.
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
