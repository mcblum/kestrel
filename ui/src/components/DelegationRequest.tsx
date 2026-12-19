import { InteractionCard } from './InteractionCard.tsx';
import { TwoLineMenu } from './controls/TwoLineMenu.tsx';
import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { InputCard } from '@kestrel/agent-contract/model';
import type { CardAnswer } from '../store.ts';

export function isDelegationRequest(card: InputCard): boolean {
  return card.kind === 'approval' && card.tool === 'delegate' && card.id.startsWith('delegate-');
}

export function DelegationRequest({ card, disabled, onAnswer }: {
  card: InputCard;
  disabled: boolean;
  onAnswer: (answer: CardAnswer) => void;
}) {
  const routes = card.options.filter(({ id }) => id === 'allow' || id.startsWith('model-'));
  const [selection, setSelection] = useState(routes.find(({ id }) => id === 'allow')?.id ?? '');
  const selected = routes.find(({ id }) => id === selection);
  const stay = card.options.find(({ id }) => id === 'continue-here');

  const choices = routes.map(({ id, label }) => {
    const details = card.delegationTasks?.flatMap((task) => task.routes?.[id] ?? []);
    const route = details?.[0];
    const mixed = details?.some((item) => item.provider !== route?.provider || item.model !== route.model || item.effort !== route.effort);
    return {
      key: id,
      name: id === 'allow' ? 'Use default' : label.replace(/^Delegate to /, ''),
      detail: mixed ? 'Uses each task’s configured route' : route
        ? <><span data-provider={route.provider}>{route.provider}</span> · {route.model} · {route.effort} effort</>
        : 'Routing details unavailable',
      checked: selected?.id === id,
      run: () => setSelection(id),
    };
  });

  return (
    <InteractionCard compact="wrap" title={card.title} icon={<ArrowUpRight />} className="delegation-request" label={<span className="interaction-card-label-icon"><ArrowUpRight aria-hidden /> New session request</span>} cancel={{ label: 'Cancel delegation', effect: 'No session is started; the agent is told it was declined.' }} busy={disabled} foldKey={card.id}
      status={routes.length > 0 || stay || selected ? { text: disabled ? 'Starting…' : 'Awaiting choice', waiting: !disabled } : undefined} acknowledge={!selected && !stay && routes.length === 0} onExit={() => onAnswer({ cancelled: true })}
      footer={<div className="delegation-request-actions interaction-card-actions">
        {routes.length > 0 && (
          <TwoLineMenu label="Routing preset" name={choices.find((choice) => choice.checked)?.name ?? 'Choose a preset'} choices={choices} disabled={disabled} />
        )}
        {stay && (
          <button type="button" className="secondary-button" disabled={disabled} onClick={() => onAnswer({ optionId: stay.id })}>
            Keep in this session
          </button>
        )}
        <button type="button" className="primary-button" disabled={disabled || !selected} onClick={() => selected && onAnswer({ optionId: selected.id })}>
          {card.title === 'Start 1 session' ? 'Start new session' : 'Start new sessions'}
        </button>
      </div>}><article aria-label={card.title} data-pending-card>
      <div className="delegation-request-body">
        {card.delegationTasks?.length ? card.delegationTasks.map((task, index) => {
          const route = selected && (task.routes?.[selected.id] ?? task.routes?.allow);
          return (
            <section key={index}>
              <h3 className="interaction-heading">{task.title}</h3>
              <p>{task.brief}</p>
              <dl>
                <div><dt>Project</dt><dd>{task.project}</dd></div>
                <div><dt>Provider</dt><dd>{route?.provider ?? (selected?.id === 'allow' ? task.runner : undefined) ?? '—'}</dd></div>
                <div><dt>Model</dt><dd>{route?.model ?? '—'}</dd></div>
                <div><dt>Effort</dt><dd>{route?.effort ?? '—'}</dd></div>
              </dl>
            </section>
          );
        }) : <p>{card.detail}</p>}
      </div>

    </article></InteractionCard>
  );
}
