import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import { loadedGrammars, loadGrammars, uncachedTokens } from '../highlight/highlighter.ts';
import { tokenNodes } from '../highlight/HighlightedCode.tsx';

type Language = 'json' | 'yaml';

export function VaultValueField({ value, language, ...props }: ComponentPropsWithoutRef<'textarea'> & {
  value: string;
  language: Language | null;
}) {
  const [ready, setReady] = useState(() => Boolean(loadedGrammars()));
  const field = useRef<HTMLTextAreaElement>(null);
  const overlay = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!language || ready) return;
    let active = true;
    void loadGrammars().then(() => {
      if (active) setReady(true);
    }, () => {});
    return () => { active = false; };
  }, [language, ready]);

  // Secret text and tokens stay with this field. The conversation highlighter caches both.
  const tokens = useMemo(() => ready && language ? uncachedTokens(language, value) : null, [language, ready, value]);
  const coloured = tokens?.some(({ role }) => role);
  const scroll = () => {
    if (!field.current || !overlay.current) return;
    overlay.current.scrollTop = field.current.scrollTop;
    overlay.current.scrollLeft = field.current.scrollLeft;
  };
  useLayoutEffect(scroll, [tokens]);

  return <span className={coloured ? 'vault-value vault-value-coloured' : 'vault-value'}>
    {coloured && tokens && <span className="vault-value-tokens" ref={overlay} aria-hidden="true">{tokenNodes(tokens)}{value.endsWith('\n') ? '\n' : null}</span>}
    <textarea ref={field} rows={5} spellCheck={false} {...props} value={value} onScroll={scroll} />
  </span>;
}
