// A factory's Context & inputs (design/factory-context, approved by Matt 2026-12-19). First the inputs as a Listing
// (docs/designs/listings.md): multiselect with Shift-range and select-all over the rows shown, search in the selection
// bar, and Turn off / Turn on / Remove as one split action; each row says the input's name with its kind and details,
// where it goes (and what kind of destination that is), its On/Off switch and Edit. Name, destination and Edit open the
// input on its own page (InputPage.tsx). Direct requests are said after the list. Then, separated by rules, the factory's
// instructions (an excerpt, Show all and Edit), its context files and its foreman, each with its action in the header.
// Search, selection, Show all and which editor is open are remembered per account and factory.
import { FactoryRoomNotice } from '../components/RoomNotice.tsx';
import { useMemo, useState, type ReactNode } from 'react';
import type { FactoryInputSummary, FactorySummary } from '@kestrel/factories';
import { Files } from 'lucide-react';
import { InteractionCard } from '../components/InteractionCard.tsx';
import { askDialog } from '../components/askDialog.ts';
import { Listing } from '../components/Listing.tsx';
import { ListingActionButton } from '../components/ListingActionButton.tsx';
import { ListingCheckbox, ListingControls, rangeClick, rowClick, useListingSelection } from '../components/ListingSelection.tsx';
import { SaveBar } from '../components/SaveBar.tsx';
import { opener, openSession, openView } from '../route.ts';
import { useDraft } from '../unsaved.ts';
import { useModelNames } from '../components/controls/useModelChoice.ts';
import { useWhoDoesWhat } from '../whoDoesWhat.ts';
import { useScopes } from './agentsData.ts';
import { useChangeDraft } from './changeDraft.ts';
import { changeFactory, projectNameOf, useForemanSession } from './factoryData.ts';
import { Section } from './Floor.tsx';
import { inputDestination, inputMatches, inputSource, mainSwitchAction, switchWords } from './inputWords.ts';
import { removeInput, setInputOn, useFactoryInputList, useFactoryInputs, useInputSwitches } from './inputsData.ts';
import { selectionKey, useRemembered } from './remembered.ts';
import { runnerLabel } from './runners.ts';
import { useAccountComputers, useWorkflows } from './workflowsData.ts';
import './factory-context.css';

/** What the foreman does before it starts work, as the factory's setting says. */
export const ASKS_WORDS = { unsure: 'Ask before starting when the destination is unclear.', always: 'Ask before every start.' } as const;
/** The same, as the foreman's summary says it. */
const ASKS_SAID = { unsure: 'Asks before starting when the destination is unclear.', always: 'Asks before every start.' } as const;

/** The factory's instructions as a preview: the first paragraph (CSS clamps it to four lines). */
export const firstParagraph = (text: string): string => text.split(/\n\s*\n/)[0] ?? '';
/** Instructions are bounded by the factories' book. */
const INSTRUCTIONS_MAX = 8000;

const editView = (f: FactorySummary, input?: string) => ({ kind: 'factories' as const, factory: f.id, section: 'address' as const, ...(input ? { item: input } : {}) });

function InputsListing({ f }: { f: FactorySummary }) {
  const switches = useInputSwitches();
  const workflows = useWorkflows();
  const scopes = useScopes();
  const computers = useAccountComputers();
  const list = useFactoryInputList(f.id);
  const { state } = useFactoryInputs(f.id, list);
  const [query, setQuery] = useRemembered(`context.${f.id}.search`, '');
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => list.map((input) => {
    const status = state?.inputs.find((x) => x.id === input.id);
    const hook = state?.hooks.find((h) => h.input === input.id);
    const source = inputSource(input, status, hook?.waiting);
    const where = inputDestination(input, workflows, (key) => projectNameOf(key, scopes), computers);
    return { input, source, where, words: [input.name, source, where.name, where.kind] };
  }), [list, state, workflows, scopes, computers]);
  const shown = useMemo(() => rows.filter((r) => inputMatches(r.words, query)), [rows, query]);
  const ids = useMemo(() => shown.map((r) => r.input.id), [shown]);
  const selection = useListingSelection(ids, selectionKey(`context.${f.id}.inputs`));
  const checked = shown.filter((r) => selection.picked.has(r.input.id)).map((r) => r.input);
  const main = mainSwitchAction(checked);
  const run = async (targets: readonly FactoryInputSummary[], action: string) => {
    if (!targets.length) return;
    if (action === 'Remove') {
      const hooks = targets.some((i) => i.kind === 'hook') ? ' Their webhook URLs stop working at once.' : '';
      if (!(await askDialog(`${targets.map((i) => i.name).join(', ')} ${targets.length === 1 ? 'is' : 'are'} removed: nothing more arrives through ${targets.length === 1 ? 'it' : 'them'}.${hooks} This cannot be undone.`, targets.length === 1 ? 'Remove input' : 'Remove inputs'))) return;
    }
    setBusy(true);
    try {
      for (const input of targets) {
        if (action === 'Remove') await removeInput(f.id, input.id);
        else if ((action === 'Turn on') !== input.on) await setInputOn(f.id, input, action === 'Turn on');
      }
      if (action === 'Remove') selection.selectShown(targets.map((i) => i.id), false);
    } finally {
      setBusy(false);
    }
  };
  return <div className="directory">
    {list.length > 0 && <ListingControls selection={selection} label="Select all inputs shown" search={{ label: 'Search inputs', value: query, onChange: setQuery }}>
      <ListingActionButton label={main} disabled={busy || !checked.length} onClick={() => void run(checked, main)}
        menu={{
          label: 'More actions', disabled: busy || !checked.length,
          items: (['Turn on', 'Turn off', 'Remove'] as const).filter((a) => a !== main).map((id) => ({ id, label: id })),
          onPick: (item) => void run(checked, item.id),
        }} />
    </ListingControls>}
    <Listing layout="list">
      {shown.map(({ input, source, where }) => {
        const picked = selection.picked.has(input.id);
        const sw = switchWords(input, switches);
        return <li key={input.id}>
          <div className={`inbox-row entry${picked ? ' chosen' : ''}`} onClick={(e) => rowClick(e, input.id, { checked: picked, toggle: selection.toggle })}>
            <ListingCheckbox id={input.id} label={input.name} checked={picked} toggle={selection.toggle} />
            <button type="button" className="openrow" aria-label={`Edit ${input.name}`}
              onClick={(e) => { if (e.shiftKey) rangeClick(e, input.id, selection.toggle); else openView(editView(f, input.id), e.metaKey || e.ctrlKey); }}>
              <span className="identity">{input.name}<small>{source}</small></span>
              <span className="target">{where.name}<small>{where.kind}</small></span>
            </button>
            <div className="tools">
              <label className="tag-rule-switch">
                <input type="checkbox" role="switch" aria-label={`${input.name} on`} checked={sw.on} disabled={busy}
                  onChange={(e) => void run([input], e.target.checked ? 'Turn on' : 'Turn off')} />
                <span>{sw.state}{sw.note && <small>{sw.note}</small>}</span>
              </label>
              <button type="button" className="secondary-button small" onClick={(e) => openView(editView(f, input.id), e.metaKey || e.ctrlKey)}>Edit</button>
            </div>
          </div>
        </li>;
      })}
    </Listing>
    {!shown.length && <small>{list.length ? 'No inputs match.' : 'No inputs yet. Add one to start work on a schedule, from tickets, pull requests or a webhook.'}</small>}
    {state && state.refused.length > 0 && <small>Lately refused: {state.refused.at(-1)!.words}</small>}
  </div>;
}

/** A section with its heading and summary on the left and its actions on the right (Storage's Automatic removal row). */
function InfoRow({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return <div className="fixed-row">
    <Section title={title}>{children}</Section>
    {actions && <div className="row-commands">{actions}</div>}
  </div>;
}

/** An inline editor's draft under the page's one Save bar: closes the editor when saved or discarded. */
function useInlineDraft(what: string, changed: boolean, problem: string | null, save: () => Promise<boolean>, close: () => void) {
  return useDraft({ what, changed, persistent: true, problem: changed ? problem : null, discard: close, save, saved: close });
}

function InstructionsEditor({ f, close }: { f: FactorySummary; close: () => void }) {
  const [text, setText] = useChangeDraft(f.id, 'instructions', f.context, f.version);
  const anchor = useInlineDraft(`${f.name}'s instructions`, text !== f.context, text.length > INSTRUCTIONS_MAX ? `Keep the instructions within ${INSTRUCTIONS_MAX.toLocaleString()} characters.` : null,
    async () => !!(await changeFactory(f.id, { context: text })), () => { setText(f.context); close(); });
  return <div className="editor">
    <span ref={anchor} className="draft-anchor" />
    <label>Factory instructions<textarea className="form-control" rows={12} maxLength={INSTRUCTIONS_MAX} value={text} onChange={(e) => setText(e.target.value)} /></label>
    <small>{text.length.toLocaleString()} of {INSTRUCTIONS_MAX.toLocaleString()} characters</small>
  </div>;
}

function ForemanEditor({ f, close }: { f: FactorySummary; close: () => void }) {
  const stored = { instructions: f.foreman.instructions, asks: f.settings.foremanAsks };
  const [form, setForm] = useChangeDraft(f.id, 'foreman', stored, f.version);
  const anchor = useInlineDraft(`${f.name}'s foreman`, form.instructions !== stored.instructions || form.asks !== stored.asks, null,
    async () => !!(await changeFactory(f.id, { foreman: { ...f.foreman, instructions: form.instructions }, settings: { ...f.settings, foremanAsks: form.asks } })), () => { setForm(stored); close(); });
  return <div className="editor">
    <span ref={anchor} className="draft-anchor" />
    <label>Before it starts work<select className="form-control" value={form.asks} onChange={(e) => setForm({ ...form, asks: e.target.value as typeof form.asks })}>{Object.entries(ASKS_WORDS).map(([k, words]) => <option key={k} value={k}>{words}</option>)}</select></label>
    <label>Routing instructions<textarea className="form-control" rows={5} value={form.instructions} placeholder="How the foreman routes what comes in, and when it asks you." onChange={(e) => setForm({ ...form, instructions: e.target.value })} /></label>
  </div>;
}

function ContextSettings({ f, open, setOpen }: { f: FactorySummary; open: string; setOpen: (id: string) => void }) {
  const who = useWhoDoesWhat();
  const nameOf = useModelNames();
  const session = useForemanSession(f.id);
  const [more, setMore] = useRemembered(`context.${f.id}.more`, '0');
  const close = () => setOpen('');
  const edit = (id: string, subject: string) => <button type="button" className="secondary-button small" aria-label={`Edit ${subject}`} disabled={!!open} onClick={() => setOpen(id)}>Edit</button>;
  const expanded = more === '1';
  const preview = firstParagraph(f.context);
  const long = preview !== f.context || preview.length > 300;
  const runner = f.foreman.runner ? runnerLabel(who, f.foreman.runner, nameOf) : 'Orchestrate preset';
  const fallbacks = f.foreman.fallbacks.map((r) => runnerLabel(who, r, nameOf));
  return <div className="context-settings">
    <InfoRow title="Factory instructions" actions={!f.builtIn && open !== 'instructions' && <>
      {long && <button type="button" className="secondary-button small" aria-expanded={expanded} aria-controls={`instructions-${f.id}`} onClick={() => setMore(expanded ? '0' : '1')}>{expanded ? 'Show less' : 'Show all'}</button>}
      {edit('instructions', 'instructions')}
    </>}>
      {open === 'instructions' && !f.builtIn ? <InstructionsEditor f={f} close={close} />
        : <div id={`instructions-${f.id}`} className="prose"><p className={expanded ? undefined : 'preview'}>{(expanded ? f.context : preview) || (f.builtIn ? 'Built into Kestrel.' : 'No instructions yet.')}</p></div>}
    </InfoRow>
    <InfoRow title="Context files">
      {f.files.length ? f.files.map((file) => <div className="context-file" key={file.name}><Files aria-hidden /><code>{file.name}</code></div>)
        : <small>{f.builtIn ? 'None.' : 'No files yet.'}</small>}
    </InfoRow>
    <InfoRow title="Foreman" actions={!f.builtIn && open !== 'foreman' && <>
      {session && <button type="button" className="secondary-button small" {...opener((newTab) => openSession(session, newTab))}>Open session</button>}
      {edit('foreman', 'foreman')}
    </>}>
      {f.builtIn ? <small>The Nest has no foreman.</small>
        : open === 'foreman' ? <ForemanEditor f={f} close={close} />
        : <div className="prose">
          <div>{runner}{fallbacks.length > 0 && ` · Falls back to ${fallbacks.join(', then ')}`}</div>
          <small>{ASKS_SAID[f.settings.foremanAsks]}</small>
          {f.foreman.instructions && <p>{f.foreman.instructions}</p>}
        </div>}
    </InfoRow>
  </div>;
}

export function FactoryContext({ f }: { f: FactorySummary }) {
  const [open, setOpen] = useRemembered(`context.${f.id}.open`, '');
  return <div className="context-body">
    {f.builtIn ? <Section title="Inputs"><small>The Nest takes no inputs.</small></Section>
      : <Section title="Inputs" count={f.inputs.length}>
        <FactoryRoomNotice factory={f.id} />
        <InputsListing f={f} />
        <small className="direct">Direct requests from Overview always go to the foreman.</small>
      </Section>}
    <ContextSettings f={f} open={open} setOpen={setOpen} />
    <SaveBar sticky watch={open} />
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
