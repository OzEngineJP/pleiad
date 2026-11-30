import { useEffect, useState, type ReactNode } from 'react';

export function DelayedWait({ children, label, startedAt, as: Element = 'div', fallback = null }: {
  children: ReactNode; label: string; startedAt?: number; as?: 'div' | 'span'; fallback?: ReactNode;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const delay = startedAt === undefined ? 150 : Math.max(0, 150 - (performance.now() - startedAt));
    const timer = setTimeout(() => setVisible(true), delay);
    return () => clearTimeout(timer);
  }, [startedAt]);
  if (!visible) return fallback;
  return <Element role="status" aria-label={label}>{children}</Element>;
}
