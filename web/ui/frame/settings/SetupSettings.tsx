import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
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

/** 使用量。エージェントの一覧は後から届くので、接続先の変わり目で読み直す。使用量を出さない画面では見張らない */
function Usage({ connections, usage, t }: { connections: AgentConnectionsSource; usage: UsageSettingsOptions; t: Translate }) {
  const backends = useSyncExternalStore(connections.subscribe, () => usage.backends);
  return <UsageSettings {...usage} backends={backends} t={t} />;
}

export function SetupSettings({ options, usage, agent, toUpdate, t }: {
  options: SetupSettingsOptions; usage?: UsageSettingsOptions; agent?: string; toUpdate?: boolean; t: Translate;
}) {
  const usageRef = useRef<HTMLDivElement>(null);
  // 「使用量」へ飛んできたとき（path の 2 つ目が usage）は、接続先の一覧を飛ばして使用量の先頭に合わせる
  const toUsage = agent === 'usage';
  const controlsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!toUsage) return;
    const align = () => usageRef.current?.scrollIntoView?.({ block: 'start' });
    align();
    // 上の接続先の一覧が後から描かれて高さが変わっても、開いた直後の少しの間は位置を合わせ直す
    // （人がスクロール・キー操作を始めたら止める）
    const controls = controlsRef.current;
    if (!controls || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(align);
    observer.observe(controls);
    const stop = () => observer.disconnect();
    const timer = window.setTimeout(stop, 2000);
    window.addEventListener('wheel', stop, { once: true, passive: true });
    window.addEventListener('touchstart', stop, { once: true, passive: true });
    window.addEventListener('keydown', stop, { once: true });
    return () => {
      stop();
      window.clearTimeout(timer);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
      window.removeEventListener('keydown', stop);
    };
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
      if ((cause as { settingFailed?: boolean }).settingFailed) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }

  return <div id="settingsAgentSlot">
    <div id="agentControls" ref={controlsRef}>
      <AgentConnections source={options.connections} agent={toUsage ? undefined : agent} toUpdate={toUpdate} live={setLive} t={t} />
      <p id="authLive" className="visually-hidden" role="status" aria-live="polite">{live}</p>
      <Button className="btn" id="refreshAgents" disabled={busy} onClick={() => void recheck()}>
        {t('settings.agents.recheck')}
      </Button>
      <p id="setupError" role="status" aria-live="polite">{error}</p>
    </div>
    {usage && <div id="agentUsage" ref={usageRef}><Usage connections={options.connections} usage={usage} t={t} /></div>}
    {options.shell && <ShellToolSettings source={options.shell} t={t} />}
  </div>;
}
