import { useEffect, useRef, useState, type FormEvent } from 'react';
import { t } from '../../../../i18n.mjs';
import { Button } from '../../../components/Button';
import { Input } from '../../../components/Input';
import { LoadState, useLoad, useStatus, type PluginsSource } from './shared';

/** コピーしたと知らせておく時間 */
const COPIED_MS = 1800;

type CliSetup = { json?: string; claude?: string };
type CopyAction = 'json' | 'claudeCommand';

/** 外の AI から Pleiad を使うときの設定のコピー */
function ExternalCli({ source }: { source: PluginsSource }) {
  const [setup, setSetup] = useState<CliSetup | null>(null);
  const [result, setResult] = useState<{ action: CopyAction; ok: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    let closed = false;
    source.request('invoke', { op: 'app.cliSetup', args: {} }).then((value: CliSetup) => { if (!closed) setSetup(value); }, () => {});
    return () => { closed = true; active.current = false; clearTimeout(timer.current); };
  }, [source]);
  if (!setup) return null;
  async function copy(action: CopyAction, text: string | undefined) {
    let ok = false;
    try {
      if (!text || !navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch { /* コピーできないときも、同じ場所に失敗と出す */ }
    if (!active.current) return;
    setResult({ action, ok });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setResult(null), COPIED_MS);
  }
  const label = (action: CopyAction, text: string) => result?.action === action
    ? (result.ok ? t('settings.updates.copied') : t('settings.updates.copyFailed'))
    : text;
  return <section className="cx-card" id="cliSetup" aria-labelledby="cliSetupTitle">
    <div className="cx-khead"><h4 id="cliSetupTitle">{t('settings.updates.mcpTitle')}</h4></div>
    <p className="cx-sub">{t('settings.updates.mcpMigration')}</p>
    <div className="acts">
      <Button className="btn btn-quiet" id="copyMcpJson" onClick={() => void copy('json', setup.json)}>{label('json', t('settings.updates.copyMcpJson'))}</Button>
      <Button className="btn btn-quiet" id="copyMcpClaude" onClick={() => void copy('claudeCommand', setup.claude)}>{label('claudeCommand', t('settings.updates.copyMcpClaude'))}</Button>
    </div>
  </section>;
}

/** 外部サービスにログインするときの共通の設定（クライアント ID メタデータの URL） */
function LoginSetting({ source }: { source: PluginsSource }) {
  const status = useStatus();
  const { data, error } = useLoad<{ settings?: { clientMetadataUrl?: string | null } }>(source, () => source.request('listPlyMcp', {}), []);
  const [value, setValue] = useState<string | null>(null);
  if (!data) return <LoadState error={error} loading />;
  const current = value ?? data.settings?.clientMetadataUrl ?? '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void status.run(async () => {
      await source.request('setPlyMcpSettings', { clientMetadataUrl: current.trim() || null });
      return t('context.saved');
    });
  };
  return <section className="cx-card">
    <div className="cx-khead"><h4>{t('mcp.advanced.summary')}</h4></div>
    <p className="cx-sub">{t('mcp.advanced.desc')}</p>
    <form className="cx-inline" onSubmit={submit}>
      <Input value={current} placeholder="https://…/client.json" aria-label={t('mcp.advanced.aria')}
        autoComplete="off" spellCheck={false} onChange={event => setValue(event.target.value)} />
      <Button className="btn btn-quiet" type="submit">{t('mcp.save')}</Button>
    </form>
    {status.node}
  </section>;
}

/** 外部サービス。ログインの共通の設定と、外の AI から Pleiad を使うときの設定 */
export function ServicesSettings({ source }: { source: PluginsSource }) {
  return <div className="cx-block">
    <LoginSetting source={source} />
    <ExternalCli source={source} />
  </div>;
}
