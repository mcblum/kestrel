// An address's two generic options on the workflow's page (docs/designs/factories.md section 7): the signature check (the
// header a sender signs in and the signing secret, HMAC-SHA256 over the body) and the field to de-duplicate on (a JSON
// pointer). Typed as drafts under the page's one Save bar (unsaved.ts); the secret goes to the sealed store of the computer
// that holds the address (this one, or the one it names, through the funnel) and is shown afterwards only as set or not
// set there, with Clear and Replace from any computer. No sender is named.
import { useState } from 'react';
import type { HookState } from '@kestrel/agent-contract/shared/workflow-input';
import { useDraft } from '../unsaved.ts';
import { setHookOptions } from './inputsData.ts';
import { useMachineName } from '../machines.ts';

const HELP = 'Optional. If the sender signs what it posts with HMAC-SHA256 over the body, name the header the signature comes in and paste the secret it signs with: anything without a good signature is dropped. A JSON pointer such as /issue/id makes everything that arrives with the same value there start one run.';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="config-field"><span>{label}</span>{children}</label>;
}

/** `collectField` false leaves collecting to the page's own destination picker (Edit input). */
export function HookOptions({ factory, input, name, hook, saved, collectField = true }: { factory: string; input: string; name: string; hook: HookState & { collect?: string }; saved: () => Promise<void>; collectField?: boolean }) {
  const [signature, setSignature] = useState<string | null>(null);
  const [dedupe, setDedupe] = useState<string | null>(null);
  const [signing, setSigning] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [collection, setCollection] = useState<string | null>(null);
  const collect = collection ?? hook.collect ?? '';
  const header = signature ?? hook.signature ?? '';
  const pointer = dedupe ?? hook.dedupe ?? '';
  const changed = header !== (hook.signature ?? '') || pointer !== (hook.dedupe ?? '') || (signing ?? '') !== '' || clearing || collect !== (hook.collect ?? '');
  const discard = () => { setSignature(null); setDedupe(null); setSigning(null); setClearing(false); setCollection(null); };
  // Held on another computer: its secrets are there, and Clear and Replace are carried to it.
  const holder = useMachineName(hook.address ? undefined : hook.heldOn);
  const where = holder ?? 'this computer';
  const isSet = holder ? Boolean(hook.signature) : hook.signing;
  const newHeader = header.trim() !== '' && header.trim() !== (hook.signature ?? '');
  const problem = newHeader && !(signing ?? '').trim() && !holder ? "Paste the sender's signing secret, or leave the signature header out." : pointer && !pointer.startsWith('/') ? 'The field is a JSON pointer starting with /, such as /issue/id.' : null;
  const anchor = useDraft({
    what: `${name}: address`,
    changed,
    problem,
    discard,
    save: async () => {
      const body = {
        ...(collect !== (hook.collect ?? '') ? { collect: collect.trim() || null, ...(collect.trim() ? { pin: null } : {}) } : {}),
        ...(header !== (hook.signature ?? '') ? { signature: header } : {}),
        ...(pointer !== (hook.dedupe ?? '') ? { dedupe: pointer } : {}),
        ...((signing ?? '').trim() ? { signing } : clearing ? { signing: '' } : {}),
      };
      if (!(await setHookOptions(factory, input, body))) return false;
      discard();
      await saved();
      return true;
    },
  });
  return <div className="factory-hook-options"><span ref={anchor} className="draft-anchor" />
    <p className="settings-help">{HELP}</p>
    <Field label="Signature header"><input className="form-control" value={header} placeholder="None" spellCheck={false} onChange={(e) => setSignature(e.target.value)} /></Field>
    <Field label="Signing secret">
      {isSet && !clearing && signing === null
        ? <span className="factory-hook-secret">Set on {where} <button type="button" className="secondary-button small" onClick={() => setClearing(true)}>Clear</button> <button type="button" className="secondary-button small" onClick={() => setSigning('')}>Replace</button></span>
        : <input className="form-control" type="password" autoComplete="off" value={signing ?? ''} placeholder={clearing ? 'Cleared when saved' : `Not set on ${where}`} onChange={(e) => { setClearing(false); setSigning(e.target.value); }} />}
    </Field>
    {collectField && <Field label="Collect into"><input className="form-control" value={collect} placeholder="Collection name" spellCheck={false} onChange={(e) => setCollection(e.target.value)} /></Field>}
    <Field label="De-duplicate on"><input className="form-control" value={pointer} placeholder="Every arrival is its own" spellCheck={false} onChange={(e) => setDedupe(e.target.value)} /></Field>
  </div>;
}
