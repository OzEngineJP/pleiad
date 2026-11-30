import { useEffect, useState, type ComponentType } from 'react';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import type { FrameSectionProps } from './types';

export function LazySettingBody({ load, section, translate: t }: {
  load: () => Promise<ComponentType<FrameSectionProps>>;
  section: FrameSectionProps;
  translate: (key: string) => string;
}) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{
    load: typeof load;
    attempt: number;
    Body?: ComponentType<FrameSectionProps>;
  }>();
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const Body = await load();
        if (active) setResult({ load, attempt, Body });
      } catch {
        if (active) setResult({ load, attempt });
      }
    })();
    return () => { active = false; };
  }, [load, attempt]);

  if (result?.load !== load || result.attempt !== attempt) {
    return <DelayedWait label={t('pending.loading')}><span className="history-line" aria-hidden="true" /></DelayedWait>;
  }
  if (result.Body) return <result.Body {...section} />;
  return <div role="alert">
    <Button className="btn" onClick={() => retry(attempt + 1)}>{t('pending.retry')}</Button>
  </div>;
}
