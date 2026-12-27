// A field for JSON or YAML, coloured as it is typed: a native textarea over the same text drawn in colour. A Vault secret's
// value and a factory store record's JSON are typed in it, so neither the text nor its tokens leave it for the shared cache.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type RefObject } from 'react';
import { loadedGrammars, loadGrammars, uncachedTokens } from '../highlight/highlighter.ts';
import { tokenNodes } from '../highlight/HighlightedCode.tsx';
import '../styles/code-field.css';

type Language = 'json' | 'yaml';

export function CodeField({ value, language, fieldRef, ...props }: ComponentPropsWithoutRef<'textarea'> & {
  value: string;
  language: Language | null;
  /** The textarea, for a page that puts the caret somewhere in it. */
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const [ready, setReady] = useState(() => Boolean(loadedGrammars()));
  const own = useRef<HTMLTextAreaElement>(null);
  const field = fieldRef ?? own;
  const overlay = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!language || ready) return;
    let active = true;
    void loadGrammars().then(() => {
      if (active) setReady(true);
    }, () => {});
    return () => { active = false; };
  }, [language, ready]);

  // The conversation highlighter would keep both.
  const tokens = useMemo(() => ready && language ? uncachedTokens(language, value) : null, [language, ready, value]);
  const coloured = tokens?.some(({ role }) => role);
  const scroll = () => {
    if (!field.current || !overlay.current) return;
    overlay.current.scrollTop = field.current.scrollTop;
    overlay.current.scrollLeft = field.current.scrollLeft;
  };
  useLayoutEffect(scroll, [field, tokens]);

  return <span className={coloured ? 'code-field code-field-coloured' : 'code-field'}>
    {coloured && tokens && <span className="code-field-tokens" ref={overlay} aria-hidden="true">{tokenNodes(tokens)}{value.endsWith('\n') ? '\n' : null}</span>}
    <textarea ref={field} rows={5} spellCheck={false} {...props} value={value} onScroll={scroll} />
  </span>;
}
