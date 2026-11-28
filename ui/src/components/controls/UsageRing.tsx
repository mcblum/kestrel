import { useEffect, useRef, useState } from 'react';

const R = 5.5;
const CIRCUMFERENCE = 2 * Math.PI * R;

export function UsageRing({ fraction }: { fraction: number }) {
  return (
    <svg className="ctx-ring" viewBox="0 0 14 14" aria-hidden>
      <circle className="ctx-track" cx="7" cy="7" r={R} />
      {fraction > 0 && <circle className="ctx-fill" cx="7" cy="7" r={R} strokeDasharray={`${Math.max(0.6, fraction * CIRCUMFERENCE)} ${CIRCUMFERENCE}`} transform="rotate(-90 7 7)" />}
    </svg>
  );
}

export function useUsagePopup<Host extends HTMLElement>() {
  const [open, setOpen] = useState(false);
  const host = useRef<Host>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!host.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  return { open, setOpen, host, button };
}
