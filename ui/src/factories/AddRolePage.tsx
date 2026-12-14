// Add a role (`#/factories/roles/new`): a role of the user's own, of one of the four kinds (shared/roles.ts), and the
// roles already added, each removable while no agent fills it. The form is the one drawn in design/workflows.
import { useState } from 'react';
import { ROLE_KINDS, KIND_LABEL, isBuiltInRole } from '@kestrel/server/roles';
import { askDialog } from '../components/askDialog.ts';
import { addRole, removeRole, useRoles } from './agentsData.ts';
import { Floor, Section } from './Floor.tsx';

export function AddRolePage() {
  const roles = useRoles();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<string>('build');
  const [about, setAbout] = useState('');
  const [busy, setBusy] = useState(false);
  const own = roles.filter((r) => !isBuiltInRole(r.id));
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    const added = await addRole({ name: name.trim(), kind, about: about.trim() });
    setBusy(false);
    if (added) { setName(''); setAbout(''); }
  }
  return <Floor factory={null} crumb="Add a role" eyebrow="Factories" title="Add a role" line="A role of your own is offered in every factory of the account.">
    <section className="reading form">
      <form onSubmit={(e) => void submit(e)}>
        <label>Role name<input required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label>Kind<select value={kind} onChange={(e) => setKind(e.target.value)}>{ROLE_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></label>
        <label>What it is for<input required value={about} onChange={(e) => setAbout(e.target.value)} /></label>
        <button type="submit" className="primary-button small" disabled={busy}>Add role</button>
      </form>
    </section>
    {own.length > 0 && <Section title="Your roles" count={own.length}>{own.map((r) => <div className="line" key={r.id}><div><b>{r.name}</b><small>{KIND_LABEL[r.kind]}{r.about ? ` · ${r.about}` : ''}</small></div>
      <button type="button" className="secondary-button small end" onClick={async () => { if (await askDialog(`${r.name} will be removed from the account's roles.`, 'Remove role')) await removeRole(r.id); }}>Remove</button></div>)}</Section>}
  </Floor>;
}
