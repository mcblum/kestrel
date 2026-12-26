// What opens under a server found in other apps (design/mcp-copies, `review` and `existing`): the copies to choose from,
// or the copies Kestrel's own server stands for. One panel for both, its text under the rows' names.
import { useState, type ReactNode } from 'react';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import type { McpComputer, McpFoundCopy } from '@kestrel/agent-contract/connect';
import { copyId, copyWords, couldRun, existingVariants, existingWords, reviewWords, runWords, valueLetters, type FoundRow } from './found-groups.ts';
import { foundUse, type ProjectNamer } from './rules.ts';

function CopyPanel({ title, help, children }: { title: string; help: ReactNode; children: ReactNode }) {
  return (
    <div className="mcp-copies-panel">
      <div className="mcp-copies-head"><strong>{title}</strong><p className="settings-help">{help}</p></div>
      {children}
    </div>
  );
}

function CopyLine({ copy, computers, letter, children }: { copy: McpFoundCopy; computers: readonly McpComputer[]; letter: string | null; children?: ReactNode }) {
  const words = copyWords(copy, computers, letter);
  const use = foundUse(copy.found);
  return (
    <span className="mcp-copy">
      <span>{words.title}</span>
      <small>{words.detail}{use && ` · ${use}`}</small>
      {copy.found.blocked && <small className="mcp-warning"><TriangleAlert aria-hidden /><span>{copy.found.blocked}</span></small>}
      {children}
    </span>
  );
}

export interface ReviewProps {
  row: FoundRow;
  computers: readonly McpComputer[];
  choice: string | undefined;
  onChoose: (option: string) => void;
  /** Lets sessions use a copy as it is, or stops that: here for a row that cannot be picked. */
  onUse: (copy: McpFoundCopy, on: boolean) => void;
  busy: boolean;
}

/** The copies of a server Kestrel does not have. */
export function CopyReview({ row, computers, choice, onChoose, onUse, busy }: ReviewProps) {
  const { options, copies, state } = row;
  const letter = valueLetters(copies);
  const words = reviewWords(row);
  const useButton = (copy: McpFoundCopy) => state === 'blocked' && copy.found.used !== null && (
    <span><button type="button" className="secondary-button small" disabled={busy} onClick={() => onUse(copy, !copy.found.used)}>{copy.found.used ? 'Stop using' : 'Use as configured'}</button></span>
  );
  return (
    <CopyPanel title={words.title} help={words.help}>
      {options.length > 1 && state !== 'blocked' ? (
        <div className="settings-choices mcp-copies-body" role="radiogroup" aria-label={`Copy of ${row.group.name} to use`}>
          {options.map((option) => (
            <label key={option.id} className="settings-choice mcp-copy-choice">
              <input type="radio" name={`copy-${row.group.id}`} checked={choice === option.id && option.from !== null} disabled={option.from === null} onChange={() => onChoose(option.id)} />
              <span className="mcp-copy-list">{option.copies.map((copy) => <CopyLine key={copyId(copy)} copy={copy} computers={computers} letter={letter(copy)} />)}</span>
            </label>
          ))}
        </div>
      ) : (
        <div className="mcp-copies-body mcp-copy-list">{copies.map((copy) => <CopyLine key={copyId(copy)} copy={copy} computers={computers} letter={copies.length > 1 ? letter(copy) : null}>{useButton(copy)}</CopyLine>)}</div>
      )}
    </CopyPanel>
  );
}

export interface ExistingProps {
  row: FoundRow;
  computers: readonly McpComputer[];
  runs: readonly string[];
  onRun: (computer: string, on: boolean) => void;
  nameOf: ProjectNamer;
}

/** The copies of a server Kestrel has: how they stand against it, and whether their computer is to run it too. */
export function ExistingReview({ row, computers, runs, onRun, nameOf }: ExistingProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const letter = valueLetters(row.copies);
  const words = existingWords(row);
  const toggle = (id: string) => setOpen((was) => new Set(was.has(id) ? [...was].filter((o) => o !== id) : [...was, id]));
  return (
    <CopyPanel title={words.title} help={<>Kestrel uses <code>{words.command}</code>{words.after}</>}>
      <div className="mcp-values">
        {existingVariants(row).map((variant) => {
          const shown = open.has(variant.id);
          return (
            <div className="mcp-value" key={variant.id}>
              <button type="button" className="mcp-value-line" aria-expanded={shown} onClick={() => toggle(variant.id)}>
                <ChevronRight className="mcp-value-caret" aria-hidden />
                <span className="mcp-value-name"><strong>{variant.title}</strong><small className="mcp-note">{variant.detail}</small></span>
                <span className="mcp-machine-status quiet">{variant.copies.length} {variant.copies.length === 1 ? 'copy' : 'copies'}</span>
              </button>
              {shown && <div className="mcp-copies-body mcp-copy-list">{variant.copies.map((copy) => <CopyLine key={copyId(copy)} copy={copy} computers={computers} letter={letter(copy)} />)}</div>}
            </div>
          );
        })}
      </div>
      {couldRun(row, computers).map((computer) => {
        const on = runs.includes(computer.id);
        const said = runWords(row, computer, on, computers, nameOf);
        const helpId = `mcp-run-${row.server!.id}-${computer.id}`;
        return (
          <div className="mcp-copies-body" key={computer.id}>
            <label className="tag-rule-switch"><input type="checkbox" role="switch" checked={on} aria-describedby={helpId} onChange={(event) => onRun(computer.id, event.target.checked)} />{said.label}</label>
            <p className="settings-help" id={helpId}>{said.help}</p>
          </div>
        );
      })}
    </CopyPanel>
  );
}
