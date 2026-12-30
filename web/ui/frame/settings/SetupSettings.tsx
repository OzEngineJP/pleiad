import { useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/Glyph';
import { resendIcon as REFRESH } from '../../../icons.mjs';
import { SettingsPageActions } from '../settings-page-slots';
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
export function SetupSettings({ options, agent, account, toUpdate, t }: { options: SetupSettingsOptions; agent?: string; account?: string; toUpdate?: boolean; t: Translate }) {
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
      if ((cause as { settingFailed?: boolean }).settingFailed) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }

  return <div id="settingsAgentSlot">
    <div id="agentControls">
      <AgentConnections source={options.connections} agent={agent} account={account} toUpdate={toUpdate} live={setLive} t={t} />
      <p id="authLive" className="visually-hidden" role="status" aria-live="polite">{live}</p>
      <SettingsPageActions><div className="usage-refresh">
        <Button className="btn btn-icon" id="refreshAgents" disabled={busy} title={t('settings.agents.recheck')} aria-label={t('settings.agents.recheck')}
          onClick={() => void recheck()}><Glyph markup={REFRESH} /></Button>
      </div></SettingsPageActions>
      <p id="setupError" role="status" aria-live="polite">{error}</p>
    </div>
  </div>;
}
