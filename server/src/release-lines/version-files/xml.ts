// A version in an XML file (pom.xml, Directory.Build.props), found with @rgrove/parse-xml, whose nodes keep their place
// in the text. `project.version` is the element path from the root. A Maven module that takes its parent's version, and
// a property (`${revision}`, `$(VersionPrefix)`), are refused with where to look instead.
import { parseXml, type XmlElement, type XmlNode } from '@rgrove/parse-xml';
import { computed, missing, notText, one, refuse, repeated, unparsable, type Places } from './place.ts';

const isElement = (node: XmlNode): node is XmlElement => node.type === 'element';
const named = (parent: XmlElement, name: string): XmlElement[] => parent.children.filter(isElement).filter((c) => c.name === name);
const elementsAt = (root: XmlElement, names: readonly string[]): XmlElement[] => (root.name === names[0] ? names.slice(1).reduce<XmlElement[]>((from, name) => from.flatMap((e) => named(e, name)), [root]) : []);

const PROPERTY = /\$\{([^}]*)\}|\$\(([^)]*)\)/;

/** Where a version made of a property is really kept, as far as the file says. */
function propertyReason(path: string, field: string, value: string): string {
  const name = PROPERTY.exec(value)?.slice(1).find(Boolean) ?? '';
  const maven = value.includes('${');
  const place = maven ? `project.properties.${name}` : `Project.PropertyGroup.${name}`;
  return computed(path, field, `It uses the property ${name.slice(0, 80)}: choose ${place.slice(0, 120)} as the element in the file that sets it, or use custom commands.`);
}

export function xmlPlaces(text: string, path: string, field: string): Places {
  let root: XmlElement | null;
  try {
    root = parseXml(text, { includeOffsets: true, ignoreUndefinedEntities: false }).root;
  } catch (error) {
    return refuse(unparsable(path, 'XML', error instanceof Error ? error.message : String(error)));
  }
  const names = field.split('.');
  const found = root ? elementsAt(root, names) : [];
  if (found.length === 0) {
    const inherits = root !== null && field === 'project.version' && elementsAt(root, ['project', 'parent', 'version']).length > 0;
    return refuse(inherits ? computed(path, field, 'It is the parent\'s version: choose the parent\'s pom.xml, or use custom commands.') : missing(path, field));
  }
  if (found.length > 1) return refuse(repeated(path, field));
  const children = found[0]!.children;
  const [content] = children;
  // Anything but one run of plain text (a comment, CDATA, an element) is not a version Kestrel can replace in place.
  if (children.length !== 1 || content!.type !== 'text' || !('text' in content!)) return refuse(notText(path, field));
  const raw = text.slice(content!.start, content!.end);
  const value = String((content as { text: string }).text).trim();
  if (!value) return refuse(notText(path, field));
  if (PROPERTY.test(value)) return refuse(propertyReason(path, field, value));
  const start = content!.start + (raw.length - raw.trimStart().length);
  return one({ start, end: start + raw.trim().length, value, write: (version) => version.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') });
}
