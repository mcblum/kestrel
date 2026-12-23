// A version in plain text: a file that holds nothing else, or the one place a line of text around it matches.
import { one, refuse, type Places } from './place.ts';

export function wholeFilePlaces(text: string, path: string): Places {
  const value = text.trim();
  if (!value) return refuse(`${path} is empty, so there is no version in it.`);
  if (/[\r\n]/.test(value)) return refuse(`${path} holds more than the version. Choose Text pattern and write the text around the version.`);
  const start = text.indexOf(value);
  return one({ start, end: start + value.length, value, write: (version) => version });
}

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function patternPlaces(text: string, path: string, pattern: string): Places {
  const [before = '', after = ''] = pattern.split('{version}');
  const around = new RegExp(`${before ? '' : '^'}(${literal(before)})([^\\r\\n]*?)(?=${after ? literal(after) : '[ \\t]*(?:\\r|\\n|$(?![\\s\\S]))'})`, before ? 'g' : 'gm');
  const found = [...text.matchAll(around)].filter((m) => m[2]);
  if (found.length === 0) return refuse(`Nothing in ${path} matches ${JSON.stringify(pattern)}. Copy the text around the version exactly, with {version} in its place.`);
  if (found.length > 1) return refuse(`${JSON.stringify(pattern)} matches ${found.length} places in ${path}, so Kestrel cannot tell which one is the version. Write more of the text around it.`);
  const start = found[0]!.index + found[0]![1]!.length;
  const value = found[0]![2]!;
  return one({ start, end: start + value.length, value, write: (version) => version });
}
