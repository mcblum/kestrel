// Overview's three views (Dashboard, Visualizer, Cluster): the one the `?view=` query names, else the one chosen last in
// this window, else Dashboard. Remembered per window for the session, as the switch always was.
export const OVERVIEW_MODES = ['dashboard', 'visualizer', 'cluster'] as const;
export type OverviewMode = (typeof OVERVIEW_MODES)[number];

export const OVERVIEW_MODE_LABEL: Readonly<Record<OverviewMode, string>> = { dashboard: 'Dashboard', visualizer: 'Visualizer', cluster: 'Cluster' };

/** Where the choice is kept (sessionStorage). */
export const OVERVIEW_MODE_KEY = 'overview-mode';

const asMode = (value: string | null): OverviewMode | null => (OVERVIEW_MODES as readonly string[]).includes(value ?? '') ? (value as OverviewMode) : null;

/** The view to open with: the query's, else the one remembered, else Dashboard. */
export function initialOverviewMode(search: string, remembered: string | null): OverviewMode {
  return asMode(new URLSearchParams(search).get('view')) ?? asMode(remembered) ?? 'dashboard';
}
