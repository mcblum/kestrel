import { memo } from 'react';
import { readout, tightestPlanWindow } from '@kestrel/agent-contract/shared/plan-usage';
import { useApp } from '../store.ts';
import { useMinuteNow } from '../useNow.ts';
import { Popup } from './Popup.tsx';
import { PlanUsageOverview } from './controls/PlanUsage.tsx';
import { UsageRing, useUsagePopup } from './controls/UsageRing.tsx';

export const SidebarPlanUsage = memo(function SidebarPlanUsage() {
  const usage = useApp((s) => s.planUsage);
  const now = useMinuteNow();
  const { open, setOpen, host, button } = useUsagePopup<HTMLDivElement>();
  const tightest = tightestPlanWindow(usage, now);
  const shown = tightest && readout(tightest.agent, usage[tightest.agent], now);
  const fraction = shown?.level === 'full' ? 1 : Math.max(0, tightest?.window.usedPercent ?? 0) / 100;
  const label = shown?.label ?? (Object.keys(usage).length ? 'Plan usage: no current figures' : 'Plan usage: nothing reported yet');

  return (
    <div ref={host}>
      <button
        ref={button}
        type="button"
        className={`brand-button ctx-button ${shown?.level ?? 'ok'}`}
        title={label}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <UsageRing fraction={fraction} />
      </button>
      {open && (
        <Popup anchor={button} side="below" align="end" gap={6} className="ctx-pop brand-usage-pop" role="dialog" aria-label="Plan usage">
          <PlanUsageOverview />
        </Popup>
      )}
    </div>
  );
});
