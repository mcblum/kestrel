export const STORE_NAME_MAX = 120;
export const storeName = (name: string): boolean => name.length <= STORE_NAME_MAX && /^[a-zA-Z0-9_-]+$/.test(name);
export const STORE_NAME_PROBLEM = 'Use short, plain names with letters, digits, hyphens or underscores.';
