// A version in a YAML file (pubspec.yaml, Chart.yaml), found with `yaml`, whose nodes keep their place in the text. An
// unquoted 1.10 is the version 1.10, not the number 1.1: the text there is what counts. An unquoted value stays unquoted
// unless the new version would then stop being text (or become something else), where it is quoted.
import { isScalar, parseAllDocuments, type Document, type Scalar } from 'yaml';
import { missing, notText, one, refuse, unparsable, type Places } from './place.ts';

type Found = { ok: true; node: Scalar; at: [number, number] } | { ok: false; reason: string };

function find(text: string, path: string, field: string): Found {
  const parsed = parseAllDocuments(text, { uniqueKeys: true });
  const documents: Document[] = Array.isArray(parsed) ? parsed : [];
  const broken = documents.flatMap((d) => d.errors)[0];
  if (broken) return { ok: false, reason: unparsable(path, 'YAML', broken.message) };
  if (documents.length > 1) return { ok: false, reason: `${path} holds several YAML documents, so Kestrel cannot tell which one has the version. Use a text pattern or custom commands.` };
  const node = documents[0]?.getIn(field.split('.'), true);
  if (node === undefined || node === null) return { ok: false, reason: missing(path, field) };
  if (!isScalar(node) || !node.range) return { ok: false, reason: notText(path, field) };
  const block = node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED';
  if (block || typeof node.value === 'boolean' || node.value === null || node.value === '') return { ok: false, reason: notText(path, field) };
  return { ok: true, node, at: [node.range[0], node.range[1]] };
}

const quoted = (version: string, style: Scalar['type']): string => (style === 'QUOTE_SINGLE' ? `'${version.replaceAll('\'', '\'\'')}'` : JSON.stringify(version));

/** Whether `version` written without quotes there is read back as itself, and as text where it was text. */
function plainFits(text: string, path: string, field: string, at: readonly [number, number], wasText: boolean, version: string): boolean {
  const next = find(text.slice(0, at[0]) + version + text.slice(at[1]), path, field);
  if (!next.ok || next.node.type !== 'PLAIN' || next.at[0] !== at[0] || next.at[1] !== at[0] + version.length) return false;
  return typeof next.node.value === 'string' ? next.node.value === version : !wasText;
}

export function yamlPlaces(text: string, path: string, field: string): Places {
  const found = find(text, path, field);
  if (!found.ok) return refuse(found.reason);
  const { node, at } = found;
  const [start, end] = at;
  const plain = node.type === 'PLAIN';
  return one({
    start,
    end,
    value: plain ? text.slice(start, end) : String(node.value),
    write: (version) => (plain && plainFits(text, path, field, at, typeof node.value === 'string', version) ? version : quoted(version, node.type)),
  });
}
