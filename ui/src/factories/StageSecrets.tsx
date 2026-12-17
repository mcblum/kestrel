// A command stage's "Vault secrets" in the stage editor (design/workflow-editor/secrets.*, approved): a heading with
// Add secret, the help line, and one row per secret, its environment variable, the Vault secret key it is filled from
// and Remove. The keys come from the Vault inventory the Vault settings page reads (useVaultInventory, one copy in the
// store); no value is ever asked for or shown. What is wrong with a row shows beside it; a refused save under `secrets`
// lands on its field by data-workflow-field (the exact path first, focusWorkflowProblem).
import { useId, useRef } from 'react';
import { Pick } from './WorkflowFields.tsx';
import { COMMAND_SECRETS_MAX, SECRETS_FULL, secretIssuesOf, secretKeyChoices, type SecretRow, type VaultKeys } from './stageSecrets.ts';

export interface StageSecretsProps {
  rows: readonly SecretRow[];
  set: (rows: SecretRow[]) => void;
  inventory: VaultKeys;
  /** A refused save's reason and its path from the stage (`secrets` or `secrets.<ENV>`). */
  refusal?: { problem: string; path: string };
}

const HELP_TAIL = ' If the computer running it can’t read a secret for this project, the stage stops and shows why.';

export function StageSecrets({ rows, set, inventory, refusal }: StageSecretsProps) {
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const issues = secretIssuesOf(rows);
  const first = issues.findIndex(Boolean);
  const full = rows.length >= COMMAND_SECRETS_MAX;
  const focusRow = (index: number) => requestAnimationFrame(() => {
    const root = section.current;
    const target = root?.querySelectorAll<HTMLElement>('.wf-secret')[index]?.querySelector<HTMLElement>('input')
      ?? root?.querySelector<HTMLElement>('.wf-secrets-add');
    target?.focus();
    target?.scrollIntoView?.({ block: 'nearest' });
  });
  const sectionRefusal = refusal?.path === 'secrets' && first < 0 ? refusal.problem : undefined;
  const empty = inventory.state === 'ready' && inventory.value.items.length === 0;
  return <section className="wf-secrets" aria-label="Vault secrets" ref={section}>
    <div className="wf-section">
      <strong tabIndex={-1} data-workflow-field={first < 0 ? 'secrets' : undefined} aria-describedby={sectionRefusal ? `${id}-section` : undefined}>Vault secrets</strong>
      <button type="button" className="secondary-button small wf-secrets-add" disabled={full}
        onClick={() => { set([...rows, ['', '']]); focusRow(rows.length); }}>Add secret</button>
    </div>
    <p className="settings-help">{rows.length ? 'Only this command gets these variables.' : 'No secrets assigned. Secrets are available only to this command.'}{HELP_TAIL}</p>
    {full && <p className="settings-help">{SECRETS_FULL}</p>}
    {empty && <p className="settings-help">There are no Vault secrets yet. Add one in Settings → Workspace → Vault.</p>}
    {inventory.state === 'unavailable' && <p className="settings-help">Vault secrets can’t be listed right now ({inventory.reason}). Keys already chosen are kept.</p>}
    {sectionRefusal && <p id={`${id}-section`} role="alert" className="wf-error">{sectionRefusal}</p>}
    {rows.map(([env, key], index) => {
      const patch = (next: SecretRow) => set(rows.map((row, i) => i === index ? next : row));
      const issue = issues[index];
      const refused = !issue && refusal && refusal.path === `secrets.${env}` ? refusal.problem : undefined;
      const control = issue?.control ?? (refused ? 'env' : undefined);
      const reason = issue?.problem ?? refused;
      const reasonId = reason ? `${id}-${index}` : undefined;
      // The first row that cannot be saved takes the section's path, so a refused save focuses it.
      const envPath = index === first && issue?.control === 'env' ? 'secrets' : `secrets.${env}`;
      return <div className="wf-fields wf-secret" key={index}>
        <label>Environment variable<input data-workflow-field={envPath} value={env} placeholder="PROVIDER_API_KEY"
          spellCheck={false} autoComplete="off" aria-invalid={control === 'env' || undefined} aria-describedby={control === 'env' ? reasonId : undefined}
          onChange={e => patch([e.target.value, key])} /></label>
        <Pick label="Vault secret key" value={key} choices={secretKeyChoices(inventory, key)} set={next => patch([env, next])}
          path={index === first && issue?.control === 'key' ? 'secrets' : undefined}
          invalid={control === 'key'} describedBy={control === 'key' ? reasonId : undefined} />
        <button type="button" className="secondary-button small" aria-label={`Remove secret ${env || `row ${index + 1}`}`}
          onClick={() => { set(rows.filter((_, i) => i !== index)); focusRow(Math.min(index, rows.length - 2)); }}>Remove</button>
        {reason && <span id={reasonId} role="alert" className="wf-error">{reason}</span>}
      </div>;
    })}
  </section>;
}
