// "Where should this session start?" (server: shared/start-base.ts, start-base/api.ts). Asked when
// Start session is pressed in a project whose checkout is not on its default branch, before the
// session exists. The latest default branch is chosen first; the answer can be remembered for the
// project (the project's Settings tab → General → New sessions start from).
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { CornerDownLeft, GitBranch } from 'lucide-react';
import { STASH_COMMAND, BASE_CHOICES, BASE_CHOICE_LABEL, describeBaseQuestion, type BaseChoice, type BaseQuestion, type AskLocalWork, type LocalWorkAnswer, type LocalWorkQuestion } from '@kestrel/server/start-base';
import { call } from '../store.ts';
import '../styles/pull-request.css';
import { BlockRunButton, CodeFrame } from './CodeBlock.tsx';
import { DialogShell } from './DialogShell.tsx';

/** What the session is started with: nothing extra when there was nothing to ask. */
export type BaseAnswer = { base?: BaseChoice; rememberBase?: boolean };

function StartBaseDialog({ question, onAnswer, onCancel }: { question: BaseQuestion; onAnswer: (answer: BaseAnswer) => void; onCancel: () => void }) {
  const [choice, setChoice] = useState<BaseChoice>('default');
  const [remember, setRemember] = useState(false);
  const { summary, notes } = describeBaseQuestion(question);
  const actions = (
    <button type="button" className="pr-merge-confirm" data-autofocus onClick={() => onAnswer({ base: choice, rememberBase: remember })}>
      <CornerDownLeft size={15} aria-hidden />
      Start session
    </button>
  );
  return (
    <DialogShell icon={<GitBranch size={20} aria-hidden />} eyebrow="NEW SESSION" title="Where should this session start?" busy={false} onClose={onCancel} actions={actions}>
      <p className="pr-merge-title">{summary}</p>
      {notes.map((note) => <p key={note} className="pr-merge-note start-base-note">{note}</p>)}
      <fieldset className="pr-merge-method">
        <legend>Start from</legend>
        {BASE_CHOICES.map((c) => (
          <label key={c} className={`pr-merge-option${choice === c ? ' selected' : ''}`}>
            <input type="radio" name="start-base" value={c} checked={choice === c} onChange={() => setChoice(c)} />
            <span>{BASE_CHOICE_LABEL(c, question)}</span>
            {c === 'default' && <span className="start-base-hint">Recommended</span>}
          </label>
        ))}
      </fieldset>
      <label className="tag-rule-switch start-base-remember">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Remember for {question.projectName}
      </label>
    </DialogShell>
  );
}

function LocalWorkDialog({ question, finish }: { question: LocalWorkQuestion; finish: (answer: LocalWorkAnswer | null) => void }) {
  const [local, setLocal] = useState(false);
  const [stashed, setStashed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { branch, ahead, behind, fetchState } = question;
  const fetched = fetchState === 'latest';
  const edits = stashed ? 0 : question.edits;
  const revision = stashed ?? question.revision;
  const stash = async () => {
    setBusy(true);
    setError('');
    try {
      const { projectId, folderId } = question;
      const result = await call<{ revision: string }>('/api/start-base/stash', { method: 'POST', body: JSON.stringify({ projectId, folderId, revision, machine: question.machine }) });
      setLocal(false);
      setStashed(result.revision);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not stash changes.');
    } finally {
      setBusy(false);
    }
  };
  const remoteLabel = behind ? `${behind} ${behind === 1 ? 'commit' : 'commits'} ahead` : 'Latest remote commit';
  const localLabel = `${ahead} local ${ahead === 1 ? 'commit' : 'commits'}`;
  const files = `${edits} changed ${edits === 1 ? 'file' : 'files'}`;
  const choices = ahead > 0
    ? [{ local: false, name: 'Remote branch', detail: remoteLabel }, { local: true, name: 'Local branch', detail: edits ? `${localLabel} + ${files}` : localLabel }]
    : [{ local: false, name: 'Start clean', detail: '' }, { local: true, name: 'Include my changes', detail: files }];
  const actions = (
    <button type="button" className="pr-merge-confirm" data-autofocus disabled={busy} onClick={() => finish({ revision, local })}>
      <CornerDownLeft size={15} aria-hidden />
      Start session
    </button>
  );
  return (
    <DialogShell icon={<GitBranch size={20} aria-hidden />} eyebrow={question.machineName ? `NEW SESSION · ${question.machineName}` : 'NEW SESSION'} title={stashed && !ahead ? 'Changes stashed' : 'Include local work?'} busy={busy} onClose={() => finish(null)} actions={actions}>
      <p className="pr-merge-title">
        {fetched && <>By default, Kestrel starts the new worktree from the latest commit on the remote <strong>{branch}</strong> branch.</>}
        {fetchState === 'disabled' && <>Your Git settings use the local <strong>{branch}</strong> branch without fetching.</>}
        {fetchState === 'failed' && <>Kestrel couldn’t refresh <strong>{branch}</strong> from the remote. The session will use the local branch.</>}
        {fetchState === 'local' && <>The session will use the local <strong>{branch}</strong> branch.</>}
      </p>
      {(ahead > 0 || edits > 0) && <fieldset className="pr-merge-method" disabled={busy}>
        <legend>{ahead ? 'Start from' : 'New worktree'}</legend>
        {choices.map((choice) => (
          <label key={choice.name} className={`pr-merge-option${local === choice.local ? ' selected' : ''}`}>
            <input type="radio" name="local-work" checked={local === choice.local} onChange={() => setLocal(choice.local)} />
            <span>{choice.name}</span>
            {choice.detail && <span className="start-base-hint">{choice.detail}</span>}
          </label>
        ))}
      </fieldset>}
      {edits > 0 && (
        <details className="setup-command pr-merge-note">
          <summary>Clean up local changes</summary>
          <p>Run saves your edits and new files in a Git stash and removes them from your checkout. Local commits stay in place.</p>
          <CodeFrame lang="bash" code={STASH_COMMAND} tools={<BlockRunButton label="Run git stash in the project checkout" busy={busy} onRun={stash} />} />
          <p>Restore the latest stash with <code>git stash pop</code> in your project folder{question.machineName ? ` on ${question.machineName}` : ''}.</p>
        </details>
      )}
      {error && <p className="pr-merge-error" role="alert">{error}</p>}
      {stashed && (
        <p className="pr-merge-note" role="status">
          Saved your changes in Git stash. {fetched && !local && 'Start session will fetch the latest remote commit again. '}
          Restore the latest stash with <code>git stash pop</code>.
        </p>
      )}
    </DialogShell>
  );
}

/** The remote start's tab has already become a session when its holder asks. Keep
 * the question independent of that tab, like showMessageDialog. */
export const askLocalWork: AskLocalWork = (question) => new Promise((resolve) => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const finish = (answer: LocalWorkAnswer | null) => {
    root.unmount();
    host.remove();
    resolve(answer);
  };
  root.render(<LocalWorkDialog question={question} finish={finish} />);
});

/**
 * Asks where a new session starts, when there is anything to ask. `ask` resolves with what to start
 * the session with, or null when the user cancelled. A server that cannot answer (an older one, or
 * an error) is not asked again: the session starts as it always did.
 */
export function useStartBase(): { ask: (projectId: string | null, folderId: string | null) => Promise<BaseAnswer | null>; askLocalWork: AskLocalWork; dialog: ReactNode } {
  const [question, setQuestion] = useState<BaseQuestion | null>(null);
  const settle = useRef<((answer: BaseAnswer | null) => void) | null>(null);
  const ask = useCallback(async (projectId: string | null, folderId: string | null): Promise<BaseAnswer | null> => {
    if (!projectId) return {};
    const checked = await call<{ question: BaseQuestion | null }>('/api/start-base/check', { method: 'POST', body: JSON.stringify({ projectId, folderId }) }).catch(() => null);
    if (!checked?.question) return {};
    const shown = checked.question;
    return new Promise<BaseAnswer | null>((resolve) => {
      settle.current = resolve;
      setQuestion(shown);
    });
  }, []);
  const finish = (answer: BaseAnswer | null) => {
    settle.current?.(answer);
    settle.current = null;
    setQuestion(null);
  };
  const dialog = question && <StartBaseDialog question={question} onAnswer={finish} onCancel={() => finish(null)} />;
  return { ask, askLocalWork, dialog };
}
