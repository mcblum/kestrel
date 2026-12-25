// Settings → Factories → Computers (docs/designs/factories.md sections 10 and 15): which computers of the account take
// factory work, one row per computer with its switch, each read from that computer's own record and changed on that
// computer (workflows/computersData.ts). A computer that cannot be reached is listed with why, never left out. Built in
// the layout of the sections above it: the drawing of Settings → Factories shows only Learning.
import { FACTORY_WORK_LABEL } from '@kestrel/agent-contract/computers';
import { SettingSection } from '../components/SettingHelp.tsx';
import { setFactoryWork, THIS_COMPUTER, useFactoryComputers } from './computersData.ts';

const HELP = (
  <p className="settings-help">
    Which computers take what arrives for a workflow. A workflow runs on the computers it lists, in order; a computer
    switched off here leaves its work to the next. With load-based routing on (Settings → Workflow), the least busy of them goes first. Each computer keeps its own switch: a change is made on that computer,
    so one that cannot be reached cannot be changed until it can.
  </p>
);

export function ComputersSetting() {
  const { rows, refresh } = useFactoryComputers();
  return (
    <SettingSection title="Computers" help={HELP}>
      {rows.map((row) => (
        <div key={row.id} className="factory-computer-row">
          <label className="tag-rule-switch">
            <input type="checkbox" aria-label={`${row.name}: ${FACTORY_WORK_LABEL}`} checked={row.takes ?? true} disabled={row.takes === null || (!row.here && row.reason !== null)}
              onChange={(e) => void setFactoryWork(row, e.target.checked, refresh)} />
            {row.name}{row.here && row.name !== THIS_COMPUTER ? ' (this computer)' : ''}
          </label>
          {row.reason && <span className="settings-help">{row.reason}</span>}
        </div>
      ))}
    </SettingSection>
  );
}
