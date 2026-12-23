// Add navigation at display time so existing guides get links too, while copied prompts
// and the history sent to the provider keep the original words.
const destinations = new Map([
  ['Settings → Permissions', '#/settings/permissions'],
  ['Settings → Connections → Sign in', '#/settings/connections'],
  ['Settings → Connections', '#/settings/connections'],
  ['Kestrel Connect', '#/settings/connections'],
  ['Connections', '#/settings/connections'],
  ['Settings → Models & roles → Who does what', '#/settings/presets'],
  ['Settings → Models & roles', '#/settings/presets'],
  ['Who does what', '#/settings/presets'],
  ['smart routing', '#/settings/presets'],
  ['Usage', '#/settings/usage'],
  ['Settings → Usage', '#/settings/usage'],
  ['Settings → Tickets', '#/settings/tickets'],
  ['Autopilot', '#/settings/git'],
  ['Bearings', '#/bearings'],
  ['Import', '#/import'],
  ['add a folder', '#/new-project'],
  ['open an assigned issue', '#/tickets'],
  ['Overview', '#/'],
]);

// Match the longest label first. Visualizer is a toggle on Overview, not its own page.
const references = new RegExp('\\b(?:' + [...destinations.keys()].sort((a, b) => b.length - a.length).join('|') + ')\\b', 'g');

export function guideLinks(text: string): string {
  return text.replace(references, label => `[${label}](${destinations.get(label)})`);
}
