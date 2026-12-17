// A factory's Context & inputs (design/factories-studio 30, 10) and webhook management. The factory's
// instructions and files, its foreman, and every input in words; an address opened shows whether it is set on this
// computer, its signature and de-duplication options (drafts under the page's one Save bar), Replace webhook URL and Remove
// address. An address itself is shown once, on the card that made or rotated it, and is never kept: not in the store,
// not remembered.
import { useState } from 'react';
import { ArrowUpRight, Bot, ChevronDown, ChevronRight, Files, Radio } from 'lucide-react';
import type { FactorySummary } from '@kestrel/server/factories';
import { scheduleWords } from '@kestrel/server/job-schedule';
import type { HookState } from '@kestrel/server/workflow-input';
import { HOOK_DROP_WORDS } from '@kestrel/server/workflow-input';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { askDialog } from '../components/askDialog.ts';
import { SaveBar } from '../components/SaveBar.tsx';
import { opener, openSession, openView } from '../route.ts';
import { useForemanSession } from './factoryData.ts';
import { Section, To } from './Floor.tsx';
import { HookOptions } from './HookOptions.tsx';
import { useInputSwitches, removeInput, rotateHook, useFactoryInputList, useFactoryInputs, type HookMade } from './inputsData.ts';
import { useWorkflows } from './workflowsData.ts';
import { useRemembered } from './remembered.ts';

/** What the foreman does before it starts work, as the factory's setting says. */
export const ASKS_WORDS = { unsure: 'Ask before starting when the destination is unclear.', always: 'Ask before every start.' } as const;

function AddressSettings({ f, hook, dropped, refresh }: { f: FactorySummary; hook: HookState & { input: string; name: string; collect?: string }; dropped: [string, number | undefined][]; refresh: () => Promise<void> }) {
  const [made, setMade] = useState<HookMade | null>(null);
  const rotate = async () => {
    if (!(await askDialog(`A new webhook URL for ${hook.name} replaces the one senders use now, which stops working at once.`, 'Replace webhook URL'))) return;
    const answer = await rotateHook(f.id, hook.input);
    if (answer) setMade(answer);
    await refresh();
  };
  const remove = async () => {
    if (!(await askDialog(`${hook.name} is removed and its webhook URL stops working at once. This cannot be undone.`, 'Remove webhook'))) return;
    await removeInput(f.id, hook.input);
    openView({ kind: 'factories', factory: f.id, section: 'context' });
  };
  return <div className="address-settings">
    <p className="note">{hook.address ? 'The webhook URL is set on this computer.' : 'The webhook URL is not set on this computer.'}{hook.waiting ? ` ${hook.waiting} waiting.` : ''}</p>
    {made && <CopyOnce name={hook.name} address={made.address} done={() => setMade(null)} />}
    {hook.address && <HookOptions factory={f.id} input={hook.input} name={hook.name} hook={hook} saved={refresh} />}
    {dropped.length > 0 && <p className="note">Dropped here: {dropped.map(([why, n]) => `${n} ${HOOK_DROP_WORDS[why] ?? why}`).join(', ')}.</p>}
    <div className="team-actions">
      <button type="button" className="secondary-button small" onClick={() => void rotate()}>Replace webhook URL</button>
      <button type="button" className="secondary-button small" onClick={() => void remove()}>Remove webhook</button>
    </div>
  </div>;
}

export function FactoryContext({ f }: { f: FactorySummary }) {
  const session = useForemanSession(f.id);
  const switches = useInputSwitches();
  const workflows = useWorkflows();
  const list = useFactoryInputList(f.id);
  const { state, refresh } = useFactoryInputs(f.id, list);
  const [open, setOpen] = useRemembered(`context.${f.id}.open`, '');
  const change = !f.builtIn && <To className="secondary-button small" view={{ kind: 'factories', factory: f.id, section: 'change' }}>Change<ArrowUpRight aria-hidden /></To>;
  return <div className="context-grid">
    <div>
      <Section title="Factory instructions" action={change}>
        <p style={{ whiteSpace: 'pre-wrap' }}>{f.context || (f.builtIn ? 'Built into Kestrel.' : 'No instructions yet.')}</p>
      </Section>
      <Section title="Context files">
        {f.files.map((file) => <div className="line" key={file.name}><Files aria-hidden /><code>{file.name}</code></div>)}
        {f.files.length === 0 && <p className="note">{f.builtIn ? 'None.' : 'No files yet.'}</p>}
      </Section>
      <Section title="Foreman">
        {f.builtIn ? <p className="note">The Nest has no foreman.</p> : <>
          {session ? <a role="link" tabIndex={0} {...opener((newTab) => openSession(session, newTab))}><Bot aria-hidden /> {f.name} foreman ↗</a> : <span><Bot aria-hidden /> {f.name} foreman</span>}
          <p className="note">{ASKS_WORDS[f.settings.foremanAsks]}</p>
        </>}
      </Section>
    </div>
    <Section title="Inputs" count={f.inputs.length + (f.builtIn ? 0 : 1)} action={f.inputs.some(i => i.kind !== 'hook') && <To view={{ kind: 'factories', factory: f.id, section: 'change', item: 'inputs' }}>Edit inputs ↗</To>}>
      {!f.builtIn && <p className="note">Schedules, tickets, pull requests and webhooks can start a workflow directly or go to the foreman.</p>}
      {!f.builtIn && <div className="line"><Radio aria-hidden /><div><b>Direct requests</b><small>Typed on the overview</small></div></div>}
      {f.inputs.map((i) => {
        const hook = i.kind === 'hook' ? state?.hooks.find((h) => h.input === i.id) : undefined;
        const shown = hook && open === i.id;
        const status = state?.inputs.find((x) => x.id === i.id);
        const collected = status?.collected;
        const dropped = Object.entries(status?.dropped ?? {}).filter(([, n]) => (n ?? 0) > 0);
        const source = i.spec?.kind === 'schedule' ? `${scheduleWords(i.spec.schedule)} · ${i.spec.schedule.zone}`
          : i.kind === 'hook' ? 'Webhook' : !i.spec ? i.words : i.spec.kind === 'ticket'
            ? [i.spec.source === 'jira' ? 'Jira' : i.spec.source === 'linear' ? 'Linear' : 'Tickets', i.spec.assigned && 'Assigned to you', i.spec.label].filter(Boolean).join(' · ')
            : 'Pull request reviews';
        const destination = i.pin ? workflows.find(w => w.id === i.pin?.workflow)?.def.name ?? 'Missing workflow'
          : i.collect ? `Collection · ${i.collect}` : 'Foreman';
        const row = <><Radio aria-hidden /><div><b>{i.name}</b><small>{source} → {destination}{i.pin?.project && ` · ${i.pin.project}`}{!i.on ? ' · switched off' : !switches[i.kind] ? ' · off in Settings' : ''}{collected === null ? ' · Waiting for store sync' : collected && ` · ${collected.count} collected`}{collected?.lastAt && ` · Last ${new Date(collected.lastAt).toLocaleString()}`}</small></div>{hook && (shown ? <ChevronDown className="end" aria-hidden /> : <ChevronRight className="end" aria-hidden />)}</>;
        return <div key={i.id}>
          {hook ? <button type="button" className="line input-row" aria-expanded={shown} onClick={() => setOpen(shown ? '' : i.id)}>{row}</button> : <div className="line">{row}</div>}
          {shown && <AddressSettings f={f} hook={hook} dropped={dropped} refresh={refresh} />}
        </div>;
      })}
      {f.builtIn && <p className="note">The Nest takes no inputs.</p>}
      {state && state.refused.length > 0 && <p className="note">Lately refused: {state.refused.at(-1)!.words}</p>}
    </Section>
    <SaveBar watch={open} />
  </div>;
}

export function CopyOnce({ name, address, done }: { name: string; address: string; done: () => void }) {
  const [copied, setCopied] = useState(false);
  return <InteractionCard label="Incoming webhook" title="Copy the webhook URL now" minimizable={false} onExit={done}
    footer={<div className="interaction-card-actions">
      <button type="button" className="secondary-button" onClick={() => void navigator.clipboard.writeText(address).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy URL'}</button>
      <button type="button" className="primary-button" onClick={done}>Done</button>
    </div>}>
    <p>{name} is ready. This URL is shown only once.</p>
    <code>{address}</code>
  </InteractionCard>;
}
