import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import type { Translate } from '../types';
import { AgentConnections, type AgentConnectionsSource } from './AgentConnections';
import { ShellToolSettings, type ShellToolSource } from './ShellToolSettings';
import { UsageSettings, type UsageSettingsOptions } from './UsageSettings';

export interface SetupSettingsOptions {
  connections: AgentConnectionsSource;
  recheck: () => Promise<unknown>;
  /** シェルの実行方法（この PC の設定）。無ければその欄を出さない */
  shell?: ShellToolSource;
}

export function SetupSettings({ options, usage, agent, t }: {
  options: SetupSettingsOptions; usage?: UsageSettingsOptions; agent?: string; t: Translate;
}) {
  const usageRef = useRef<HTMLDivElement>(null);
  // 「使用量」へ飛んできたとき（path の 2 つ目が usage）は、接続先の一覧を飛ばして使用量の先頭に合わせる
  const toUsage = agent === 'usage';
  useEffect(() => {
    if (toUsage) usageRef.current?.scrollIntoView?.({ block: 'start' });
  }, [toUsage, Boolean(usage)]);
  const checking = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [live, setLive] = useState('');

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
      <AgentConnections source={options.connections} agent={toUsage ? undefined : agent} live={setLive} t={t} />
      <p id="authLive" className="visually-hidden" role="status" aria-live="polite">{live}</p>
      <Button className="btn" id="refreshAgents" disabled={busy} onClick={() => void recheck()}>
        {t('settings.agents.recheck')}
      </Button>
      <p id="setupError" role="status" aria-live="polite">{error}</p>
    </div>
    {usage && <div id="agentUsage" ref={usageRef}><UsageSettings {...usage} t={t} /></div>}
    {options.shell && <ShellToolSettings source={options.shell} t={t} />}
  </div>;
}
