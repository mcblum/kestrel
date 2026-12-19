import { testsForField, type Condition, type FieldScope } from "@kestrel/agent-contract/shared/workflow-conditions";

import { FIELD_KINDS, type AnswerValue, type Field } from '@kestrel/agent-contract/shared/workflow-fields';

export type Choice = readonly [string, string];

export function Pick({ label, value, choices, set, path, invalid, describedBy, disabled }: {
  label: string; value: string; choices: readonly Choice[]; set: (value: string) => void; path?: string;
  invalid?: boolean; describedBy?: string; disabled?: boolean;
}) {
  return <label>{label}<select data-workflow-field={path} value={value} onChange={e => set(e.target.value)}
    aria-invalid={invalid || undefined} aria-describedby={describedBy} disabled={disabled}>
    {!choices.some(([key]) => key === value) && <option value={value}>{value || 'Choose…'}</option>}
    {choices.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
  </select></label>;
}

export function Input({ label, value, set, multiline, path }: { label: string; value: string; set: (value: string) => void; multiline?: boolean; path?: string }) {
  return <label>{label}{multiline
    ? <textarea data-workflow-field={path} value={value} onChange={e => set(e.target.value)} rows={3} />
    : <input data-workflow-field={path} value={value} onChange={e => set(e.target.value)} />}
  </label>;
}

export function Check({ label, value, set }: { label: string; value: boolean; set: (value: boolean) => void }) {
  return <label className="wf-check"><input type="checkbox" checked={value} onChange={e => set(e.target.checked)} />{label}</label>;
}

export function AnswerEditor({ field, value, set }: { field: Field; value: AnswerValue | undefined; set: (value?: AnswerValue) => void }) {
  if (field.kind === 'toggle') {
    return <Pick label={field.label} value={value === undefined ? '' : String(value)}
      choices={[[ '', 'Unspecified' ], [ 'true', 'On' ], [ 'false', 'Off' ]]} set={next => set(next === '' ? undefined : next === 'true')} />;
  }
  if (field.kind === 'choice') {
    return <Pick label={field.label} value={String(value ?? '')} choices={[[ '', 'Unspecified' ], ...(field.values ?? []).map(item => [item.id, item.label] as const)]} set={next => set(next || undefined)} />;
  }
  if (field.kind === 'choices') {
    const picked = Array.isArray(value) ? value : [];
    return <fieldset><legend>{field.label}</legend>{(field.values ?? []).map((item, index) => <Check key={index} label={item.label} value={picked.includes(item.id)}
      set={checked => set(checked ? [...picked, item.id] : picked.filter(id => id !== item.id))} />)}</fieldset>;
  }
  return <Input label={field.label} value={String(value ?? '')} multiline={field.multiline} set={next => set(next === '' ? undefined : field.kind === 'number' ? Number(next) : next)} />;
}

export function Fields({ fields, set }: { fields: readonly Field[]; set: (fields: Field[]) => void }) {
  return <div className="wf-form">
    {fields.map((field, index) => {
      const update = (patch: Partial<Field>) => set(fields.map((f, i) => i === index ? { ...f, ...patch } : f));
      return <div className="wf-fields" key={index}>
        <Input label="Label" value={field.label} set={label => update({ label })} />
        <Input label="Field ID" value={field.id} set={id => update({ id })} />
        <Pick label="Field type" value={field.kind} choices={FIELD_KINDS.map(kind => [kind, kind])} set={kind => set(fields.map((f, i) =>
          i === index ? { id: f.id, label: f.label, kind: kind as Field['kind'], required: f.required, help: f.help } : f))} />
        <Input label="Help" value={field.help ?? ''} set={help => update({ help })} />
        {(field.kind === 'choice' || field.kind === 'choices') && <div className="wf-form">
          <strong>Choices</strong>
          {(field.values ?? []).map((value, i) => {
            const edit = (patch: Partial<typeof value>) => update({ values: field.values?.map((old, index) => index === i ? { ...old, ...patch } : old) });
            return <div className="wf-fields" key={i}>
              <Input label="Choice ID" value={value.id} set={id => edit({ id })} />
              <Input label="Choice label" value={value.label} set={label => edit({ label })} />
              <Input label="Choice help" value={value.help ?? ''} set={help => edit({ help })} />
              <button type="button" className="secondary-button small" onClick={() => update({ values: field.values?.filter((_, index) => i !== index) })}>Remove choice</button>
            </div>;
          })}
          <button type="button" className="secondary-button small" onClick={() => {
            const values = field.values ?? [];
            let index = values.length + 1;
            while (values.some(value => value.id === `choice${index}`)) index++;
            update({ values: [...values, { id: `choice${index}`, label: 'New choice' }] });
          }}>Add choice</button>
        </div>}
        <AnswerEditor field={{ ...field, label: 'Default' }} value={field.default} set={value => update({ default: value })} />
        {field.kind === 'text' && <Check label="Multiple lines" value={!!field.multiline} set={value => update({ multiline: value || undefined })} />}
        {field.kind === 'number' && <>
          <Input label="Minimum" value={String(field.min ?? '')} set={value => update({ min: value === '' ? undefined : Number(value) })} />
          <Check label="Whole numbers" value={!!field.whole} set={value => update({ whole: value || undefined })} />
        </>}
        {(field.kind === 'number' || field.kind === 'text') && <Input label="Maximum" value={String(field.max ?? '')} set={value => update({ max: value === '' ? undefined : Number(value) })} />}
        <Check label="Required" value={!!field.required} set={value => update({ required: value || undefined })} />
        <button type="button" className="secondary-button small" onClick={() => set(fields.filter((_, i) => index !== i))}>Remove field</button>
      </div>;
    })}
    <button type="button" className="secondary-button small" onClick={() => {
      let index = fields.length + 1;
      while (fields.some(field => field.id === `field${index}`)) index++;
      set([...fields, { id: `field${index}`, label: 'New field', kind: 'text' }]);
    }}>Add field</button>
  </div>;
}

export function ConditionEditor({ label, value, scope, set, path }: {
  label: string; path: string; value: Condition | undefined; scope: FieldScope; set: (condition?: Condition) => void;
}) {
  const entries = [...scope.entries()];
  const sample = (ref: string, test?: ReturnType<typeof testsForField>[number]): Condition => {
    const field = scope.get(ref);
    const kind = test ?? (field ? testsForField(field)[0] : 'answered');
    if (kind === 'on') return { field: ref, on: true };
    if (kind === 'answered') return { field: ref, answered: true };
    if (kind === 'includes') return { field: ref, includes: field?.values?.[0]?.id ?? '' };
    return { field: ref, equals: field?.kind === 'number' ? (field.min ?? 0) : (field?.values?.[0]?.id ?? '') };
  };
  const wrap = (condition: Condition, update: (next: Condition) => void) => <div className="wf-tools">
    <button type="button" className="secondary-button small" onClick={() => update({ all: [condition] })}>Match all</button>
    <button type="button" className="secondary-button small" onClick={() => update({ any: [condition] })}>Match any</button>
    <button type="button" className="secondary-button small" onClick={() => update({ not: condition })}>Negate</button>
  </div>;
  const node = (condition: Condition, update: (next: Condition) => void): React.ReactNode => {
    if ('not' in condition) return <div className="wf-form"><span>Not</span>{node(condition.not, not => update({ not }))}{wrap(condition.not, not => update({ not }))}</div>;
    if ('all' in condition || 'any' in condition) {
      const key = 'all' in condition ? 'all' : 'any';
      const parts = 'all' in condition ? condition.all : condition.any;
      return <div className="wf-form"><strong>{key === 'all' ? 'All match' : 'Any match'}</strong>
        {parts.map((part, index) => <div key={index} className="wf-form">{node(part, next => update({ [key]: parts.map((item, i) => i === index ? next : item) } as Condition))}
          {wrap(part, next => update({ [key]: parts.map((item, i) => i === index ? next : item) } as Condition))}
          {parts.length > 1 && <button type="button" className="secondary-button small" onClick={() => update({ [key]: parts.filter((_, i) => i !== index) } as Condition)}>Remove test</button>}</div>)}
        <button type="button" className="secondary-button small" onClick={() => update({ [key]: [...parts, sample(entries[0]?.[0] ?? '')] } as Condition)}>Add test</button>
      </div>;
    }
    const field = scope.get(condition.field);
    const test = 'equals' in condition ? 'equals' : 'includes' in condition ? 'includes' : 'on' in condition ? 'on' : 'answered';
    const values = field?.values?.map(item => [item.id, item.label] as const);
    return <div className="wf-fields">
      <Pick label="Field" value={condition.field} choices={entries.map(([ref, field]) => [ref, field.label])} set={ref => update(sample(ref))} />
      <Pick label="Test" value={test} choices={(field ? testsForField(field) : [test]).map(test => [test, test])}
        set={next => update(sample(condition.field, next as typeof test))} />
      {'on' in condition && <Check label="Is on" value={condition.on} set={on => update({ ...condition, on })} />}
      {'answered' in condition && <Check label="Is answered" value={condition.answered} set={answered => update({ ...condition, answered })} />}
      {'includes' in condition && <Pick label="Value" value={condition.includes} choices={values ?? []} set={includes => update({ ...condition, includes })} />}
      {'equals' in condition && (values
        ? <Pick label="Value" value={String(condition.equals)} choices={values} set={equals => update({ ...condition, equals })} />
        : <Input label="Value" value={String(condition.equals)} set={equals => update({ ...condition, equals: field?.kind === 'number' ? Number(equals) : equals })} />)}
    </div>;
  };
  return <details><summary data-workflow-field={path}>{label}{value && ' · Conditional'}</summary>
    {value && node(value, set)}
    <div className="wf-tools">
      {!value && <button type="button" className="secondary-button small" disabled={!entries.length} onClick={() => set(sample(entries[0]![0]))}>Add condition</button>}
      {value && <>
        {wrap(value, set)}
        <button type="button" className="secondary-button small" onClick={() => set()}>Remove condition</button>
      </>}
    </div>
  </details>;
}
