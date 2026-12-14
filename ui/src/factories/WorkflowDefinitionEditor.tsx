import { useEffect, useMemo, useRef, useState } from 'react';
import { loadedGrammars, loadGrammars, tokensNow } from '../highlight/highlighter.ts';
import '../styles/code-tokens.css';

export function WorkflowDefinitionEditor({ value, version, locked, onChange }: {
  value: string; version: number; locked: boolean; onChange: (value: string) => void;
}) {
  const paint = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const [ready, setReady] = useState(() => loadedGrammars() !== null);
  useEffect(() => {
    if (ready) return;
    let mounted = true;
    void loadGrammars().then(() => { if (mounted) setReady(true); }, () => undefined);
    return () => { mounted = false; };
  }, [ready]);
  const tokens = useMemo(() => ready ? tokensNow('json', value) : null, [ready, value]);
  const numbers = useMemo(() => value.split('\n').map((_, i) => i + 1).join('\n'), [value]);
  return <section className="wf-definition" aria-label="Workflow definition">
    <header><strong>Workflow definition</strong><span>JSON · Version {version}</span></header>
    <div className="wf-source">
      <pre ref={gutter} className="wf-gutter" aria-hidden="true">{numbers}{'\n'}</pre>
      <div className="wf-code">
        <pre ref={paint} aria-hidden="true">{tokens?.map(({ text, role }, i) => role ? <span key={i} className={`tok-${role}`}>{text}</span> : text) ?? value}{'\n'}</pre>
        <textarea aria-label="Workflow definition JSON" value={value} readOnly={locked} onChange={e => onChange(e.target.value)} onScroll={e => {
          const { scrollLeft, scrollTop } = e.currentTarget;
          if (paint.current) {
            paint.current.scrollLeft = scrollLeft;
            paint.current.scrollTop = scrollTop;
          }
          if (gutter.current) gutter.current.scrollTop = scrollTop;
        }} spellCheck={false} wrap="off" autoCapitalize="off" autoCorrect="off" />
      </div>
    </div>
  </section>;
}
