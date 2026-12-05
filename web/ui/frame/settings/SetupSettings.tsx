import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import type { Translate } from '../types';
import { createAgentSetupPresentation } from '../../../agent-setup-presentation.mjs';
import { ShellToolSettings, type ShellToolSource } from './ShellToolSettings';

export interface SetupSettingsOptions {
  presentation: Parameters<typeof createAgentSetupPresentation>[0];
  recheck: () => Promise<unknown>;
  /** シェルの実行方法（この PC の設定）。無ければその欄を出さない */
  shell?: ShellToolSource;
}

export function SetupSettings({ options, agent, t }: { options: SetupSettingsOptions; agent?: string; t: Translate }) {
  const cards = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  const checking = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    if (!cards.current || !live.current) return;
    const attach = createAgentSetupPresentation(options.presentation, t);
    return attach({ cards: cards.current, live: live.current }, agent);
  }, [options.presentation, agent, t]);

  async function recheck() {
    if (checking.current) return;
    checking.current = true;
    setBusy(true);
    setError('');
    try {
      await options.recheck();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }

  return <div id="settingsAgentSlot">
    <div id="agentControls">
      <div id="authSec" ref={cards} />
      <p id="authLive" ref={live} className="visually-hidden" role="status" aria-live="polite" />
      <Button className="btn" id="refreshAgents" disabled={busy} onClick={() => void recheck()}>
        {t('settings.agents.recheck')}
      </Button>
      <p id="setupError" role="status" aria-live="polite">{error}</p>
    </div>
    {options.shell && <ShellToolSettings source={options.shell} t={t} />}
  </div>;
}
