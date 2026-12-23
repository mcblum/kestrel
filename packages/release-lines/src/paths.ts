// Repository-relative paths and dotted JSON field names in release-line settings. Pure.

export const PATH_MAX = 300;
export const FIELD_MAX = 200;

/** Why `path` is not a file path inside the repository, written with "/", or null when it is. */
export function relativePathProblem(path: string, what: string): string | null {
  if (!path) return `Enter the ${what}, relative to the repository's root.`;
  if (path.length > PATH_MAX) return `The ${what} can be at most ${PATH_MAX} characters.`;
  if (/[\x00-\x1f\x7f\\]/.test(path)) return `The ${what} must use "/" between folders and no control characters.`;
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return `The ${what} must be relative to the repository's root, not start with "${path.slice(0, path.startsWith('/') ? 1 : 2)}".`;
  if (path.split('/').some(part => part === '' || part === '.' || part === '..')) return `The ${what} "${path}" must name a file inside the repository, with no empty, "." or ".." parts.`;
  return null;
}

/** Why `field` is not a dotted JSON key (`version`, `package.version`), or null when it is. */
export function fieldProblem(field: string): string | null {
  if (!field) return 'Enter the JSON field that holds the version, such as version.';
  if (field.length > FIELD_MAX) return `The version field can be at most ${FIELD_MAX} characters.`;
  if (/[\x00-\x1f\x7f]/.test(field) || field.split('.').some(part => part === '')) return `"${field}" is not a JSON field: write keys separated by dots, such as package.version.`;
  return null;
}
