import { useEffect, useState, type ReactNode } from 'react';

export function DelayedWait({ children, label, startedAt }: { children: ReactNode; label: string; startedAt?: number }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const delay = startedAt === undefined ? 150 : Math.max(0, 150 - (performance.now() - startedAt));
    const timer = setTimeout(() => setVisible(true), delay);
    return () => clearTimeout(timer);
  }, [startedAt]);
  if (!visible) return null;
  return <div role="status" aria-label={label}>{children}</div>;
}
