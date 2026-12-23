// A build setting in an Xcode project (project.pbxproj) or an .xcconfig file. A project repeats the setting for each
// configuration of each target, so every copy is written; copies that differ are refused, since no one version is the
// project's. Text inside quoted scripts and comments is passed over.
import { computed, missing, refuse, type Place, type Places } from './place.ts';

const PLAIN = /^[A-Za-z0-9_./]+$/;

function projectPlaces(text: string, name: string): Place[] {
  const found: Place[] = [];
  // One token at a time: a comment, a setting with its value, a quoted string, or any other character.
  const token = new RegExp(`/\\*[\\s\\S]*?\\*/|(?<![A-Za-z0-9_])"?${name}(?:\\[[^\\]\\n]*\\])?"?(\\s*=\\s*)("(?:[^"\\\\]|\\\\[\\s\\S])*"|[^;\\s"]+)\\s*;|"(?:[^"\\\\]|\\\\[\\s\\S])*"`, 'g');
  for (const m of text.matchAll(token)) {
    const raw = m[2];
    if (raw === undefined) continue;
    const start = m.index + m[0].lastIndexOf(raw);
    const quoted = raw.startsWith('"');
    found.push({
      start,
      end: start + raw.length,
      value: quoted ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw,
      write: (version) => (!quoted && PLAIN.test(version) ? version : `"${version.replace(/[\\"]/g, '\\$&')}"`),
    });
  }
  return found;
}

function configPlaces(text: string, name: string): Place[] {
  const line = new RegExp(`^([ \\t]*${name}(?:\\[[^\\]\\n]*\\])?[ \\t]*=[ \\t]*)((?:(?!//)[^\\r\\n])*)`, 'gm');
  return [...text.matchAll(line)].map((m) => {
    const value = m[2]!.trimEnd();
    const start = m.index + m[1]!.length;
    return { start, end: start + value.length, value, write: (version: string) => version };
  });
}

export function xcodePlaces(text: string, path: string, field: string): Places {
  const found = path.endsWith('.xcconfig') ? configPlaces(text, field) : projectPlaces(text, field);
  const values = [...new Set(found.map((p) => p.value))];
  if (values.length === 0 || values.every((v) => v === '')) return refuse(missing(path, field));
  if (values.some((v) => v.includes('$('))) return refuse(computed(path, field, 'Choose the .xcconfig file or build setting it comes from, or use custom commands.'));
  if (values.length > 1) return refuse(`${path} sets ${field} to different versions (${values.slice(0, 5).join(', ')}), so Kestrel cannot tell which one is the project's. Give its targets one version, or use custom commands.`);
  return { ok: true, value: found };
}
