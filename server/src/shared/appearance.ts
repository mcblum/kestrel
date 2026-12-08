// How Kestrel looks on this computer (0.0.20, matt/kestrel#21): light, dark or the system's; the
// font code is drawn in; the terminal's text size; the message box's text size and a scale for a
// conversation's text (0.0.34); higher-contrast text for code; and diffs in
// blue and orange for people who do not tell red from green. A preference of the window, kept in
// the browser (ui/src/appearance.ts), not server data. Pure and browser-safe.

export type Theme = 'system' | 'light' | 'dark';
export type Contrast = 'standard' | 'high';
export type DiffColors = 'red-green' | 'blue-orange';

export interface Appearance {
  theme: Theme;
  /** A font family for code, diffs and the terminal; '' for the system's monospace. */
  codeFont: string;
  terminalFontSize: number;
  /** The message box's text size in px (every composer: a new session's, a session's, editing a queued message). */
  composerFontSize: number;
  /**
   * A conversation's text as a scale of its own sizes (1 is as drawn): its messages' text is several
   * sizes (body, headings, code, tables), so one scale keeps them in proportion (Matt, 2026-11-28).
   */
  chatTextScale: number;
  contrast: Contrast;
  diffColors: DiffColors;
}

export const MIN_TERMINAL_FONT = 9;
export const MAX_TERMINAL_FONT = 24;
export const MIN_COMPOSER_FONT = 12;
export const MAX_COMPOSER_FONT = 20;
/** The scales a conversation's text is offered at, smallest first; anything else read back goes to the nearest. */
export const CHAT_TEXT_SCALES: readonly number[] = [0.85, 0.9, 1, 1.1, 1.25, 1.5];
export const DEFAULT_APPEARANCE: Appearance = { theme: 'dark', codeFont: '', terminalFontSize: 12, composerFontSize: 14, chatTextScale: 1, contrast: 'standard', diffColors: 'red-green' };

export const THEME_LABEL: Record<Theme, string> = { system: 'Match the system', light: 'Light', dark: 'Dark' };
/**
 * Setup asks how Kestrel should look (0.0.23; Matt, 2026-11-21): dark, light, or as the system is
 * set, in that order, with dark chosen until the user picks. Someone who skips setup keeps
 * `DEFAULT_APPEARANCE`.
 */
export const SETUP_THEMES: readonly Theme[] = ['dark', 'light', 'system'];
export const SETUP_THEME: Theme = 'dark';
export const SETUP_THEME_NOTE: Record<Theme, string> = {
  dark: 'Light text on a dark window.',
  light: 'Dark text on a light window.',
  system: 'Dark or light, whichever this computer is set to.',
};

export const DIFF_LABEL: Record<DiffColors, string> = { 'red-green': 'Green and red', 'blue-orange': 'Blue and orange' };

/** Fonts offered by name; any other installed font can be typed. '' is the system's own. */
export const CODE_FONTS: readonly string[] = ['', 'SF Mono', 'Menlo', 'Monaco', 'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Source Code Pro', 'IBM Plex Mono'];

const SYSTEM_MONO = 'ui-monospace, SFMono-Regular, Menlo, monospace';
const MAX_FONT_NAME = 60;

/** Why `name` cannot be a font family, or null when it can ('' is the system's). It goes into a style, so only what a font name is made of. */
export function codeFontProblem(name: string): string | null {
  if (!name) return null;
  if (name.length > MAX_FONT_NAME) return `A font name can be at most ${MAX_FONT_NAME} characters.`;
  return /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(name) ? null : 'A font name is letters, digits, spaces, dots, dashes and underscores.';
}

/** The font stack for code: the chosen font first, then the system's, so a font that is not installed falls back. */
export const codeFontStack = (font: string): string => (font && codeFontProblem(font) === null ? `"${font}", ${SYSTEM_MONO}` : SYSTEM_MONO);

export const clampTerminalFont = (size: number): number => Math.max(MIN_TERMINAL_FONT, Math.min(MAX_TERMINAL_FONT, Math.round(size)));
export const clampComposerFont = (size: number): number => Math.max(MIN_COMPOSER_FONT, Math.min(MAX_COMPOSER_FONT, Math.round(size)));
/** The offered scale nearest `scale` (the smaller of two as near). */
export const nearestChatScale = (scale: number): number => CHAT_TEXT_SCALES.reduce((best, step) => (Math.abs(step - scale) < Math.abs(best - scale) ? step : best));
/** A scale as the setting shows it: 1.1 is "110%". */
export const scalePercent = (scale: number): string => `${Math.round(scale * 100)}%`;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Stored preferences as read back: anything unreadable is the default for that part. */
export function sanitizeAppearance(value: unknown): Appearance {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const font = typeof v.codeFont === 'string' ? v.codeFont.trim() : '';
  return {
    theme: v.theme === 'light' || v.theme === 'dark' || v.theme === 'system' ? v.theme : DEFAULT_APPEARANCE.theme,
    codeFont: codeFontProblem(font) === null ? font : '',
    terminalFontSize: isNumber(v.terminalFontSize) ? clampTerminalFont(v.terminalFontSize) : DEFAULT_APPEARANCE.terminalFontSize,
    composerFontSize: isNumber(v.composerFontSize) ? clampComposerFont(v.composerFontSize) : DEFAULT_APPEARANCE.composerFontSize,
    chatTextScale: isNumber(v.chatTextScale) ? nearestChatScale(v.chatTextScale) : DEFAULT_APPEARANCE.chatTextScale,
    contrast: v.contrast === 'high' ? 'high' : 'standard',
    diffColors: v.diffColors === 'blue-orange' ? 'blue-orange' : 'red-green',
  };
}

/** Whether the window is drawn dark: the choice, or the system's when it is left to the system. */
export const isDark = (theme: Theme, systemDark: boolean): boolean => (theme === 'system' ? systemDark : theme === 'dark');

/** The custom properties the stylesheets read, by name: the code font, the message box's text size, and the scale every text size of a conversation's messages is multiplied by. */
export interface RootProperties {
  '--mono': string;
  '--composer-font-size': string;
  '--chat-text-scale': string;
}

export interface RootLook {
  colorScheme: string;
  contrast: Contrast;
  diff: DiffColors;
  properties: RootProperties;
}

/** What goes on the page's root element: the colour scheme the stylesheets' light-dark() follows, what the high-contrast and diff rules key on, and the custom properties. */
export function rootLook(appearance: Appearance): RootLook {
  return {
    colorScheme: appearance.theme === 'system' ? 'light dark' : appearance.theme,
    contrast: appearance.contrast,
    diff: appearance.diffColors,
    properties: {
      '--mono': codeFontStack(appearance.codeFont),
      '--composer-font-size': `${appearance.composerFontSize}px`,
      '--chat-text-scale': String(appearance.chatTextScale),
    },
  };
}

/** The terminal's own colours: grey surfaces as the app's, xterm's colours for program output. */
export function terminalColors(dark: boolean, contrast: Contrast): { background: string; foreground: string; cursor: string; selectionBackground: string } {
  const ink = dark ? (contrast === 'high' ? '#ffffff' : '#e6e6e6') : contrast === 'high' ? '#000000' : '#1f1f1f';
  return { background: dark ? '#1c1c1d' : '#fafafa', foreground: ink, cursor: ink, selectionBackground: dark ? '#4a4a4c' : '#cfcfcf' };
}
