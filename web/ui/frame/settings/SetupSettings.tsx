import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import type { Translate } from '../types';
import { AgentConnections, type AgentConnectionsSource } from './AgentConnections';
import type { ShellToolSource } from './ShellToolSettings';

export interface SetupSettingsOptions {
  connections: AgentConnectionsSource;
  recheck: () => Promise<unknown>;
  /** シェルの実行方法（この PC の設定）。操作の権限のページの「シェル」のタブが使う */
  shell?: ShellToolSource;
}

/** 設定 › 接続先 › エージェント。agent は、開いたときに広げて示すエージェント。toUpdate は、その行の［更新］へ焦点を置く */
export function SetupSettings({ options, agent, toUpdate, t }: { options: SetupSettingsOptions; agent?: string; toUpdate?: boolean; t: Translate }) {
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
      <AgentConnections source={options.connections} agent={agent} toUpdate={toUpdate} live={setLive} t={t} />
      <p id="authLive" className="visually-hidden" role="status" aria-live="polite">{live}</p>
      <Button className="btn" id="refreshAgents" disabled={busy} onClick={() => void recheck()}>
        {t('settings.agents.recheck')}
      </Button>
      <p id="setupError" role="status" aria-live="polite">{error}</p>
    </div>
  </div>;
}
