// SCRIPTED: what a scripted stage reports, read from its opening as a real agent would: its first choice as `to`, unless
// Kestrel picks the way, and a value that fits for each one it is asked to hand over (workflow-outputs.ts `outputLines`).
export interface ScriptedReport {
  to?: string;
  values?: Record<string, unknown>;
}

/** The first value a line of the opening takes ("- "issue" (Issue): a number from 1 to 9; required."). */
function sampleOf(takes: string): unknown {
  if (takes.startsWith('true or false')) return true;
  const first = /^(?:a list of some|one) of "([^"]*)"/.exec(takes)?.[1];
  if (first !== undefined) return takes.startsWith('a list') ? [first] : first;
  const low = /^a (?:whole )?number from (-?[\d.]+)/.exec(takes)?.[1];
  if (low !== undefined) return Number(low);
  return 'sample';
}

export function scriptedReport(opening: string): ScriptedReport {
  const asked = opening.indexOf('Hand over these values');
  const lines = asked < 0 ? [] : opening.slice(asked).split('\n').slice(1);
  const end = lines.findIndex((l) => !l.startsWith('- '));
  const values = Object.fromEntries((end < 0 ? lines : lines.slice(0, end)).flatMap((line) => {
    const m = /^- "([\w-]+)" \(.*?\): (.*)$/.exec(line);
    return m ? [[m[1]!, sampleOf(m[2]!)]] : [];
  }));
  // A stage with a card lists the card's slots above its choices.
  const at = opening.indexOf('Your choices:');
  const to = at < 0 ? undefined : /^- "([^"]+)"/m.exec(opening.slice(at))?.[1];
  return { ...(to ? { to } : {}), ...(Object.keys(values).length > 0 ? { values } : {}) };
}
