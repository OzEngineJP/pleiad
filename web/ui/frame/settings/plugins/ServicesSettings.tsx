import { useEffect, useRef, useState } from 'react';
import { t } from '../../../../i18n.mjs';
import { Button } from '../../../components/Button';
import { CopyGlyph } from '../../../components/CopyGlyph';
import { SettingRow } from '../../../patterns/SettingRow';
import { SettingSection } from '../../../patterns/SettingSection';
import { LoadState, useLoad, type PluginsSource } from './shared';

/** コピーしたと知らせておく時間 */
const COPIED_MS = 1800;

type CliSetup = { json?: string; claude?: string };
type CopyAction = 'json' | 'claudeCommand';

/** 外の AI から使う: 外の AI から Pleiad を使うときの設定のコピー */
export function ExternalCli({ source }: { source: PluginsSource }) {
  const { data: setup, error } = useLoad<CliSetup>(source, () => source.request('invoke', { op: 'app.cliSetup', args: {} }), []);
  const [result, setResult] = useState<{ action: CopyAction; ok: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; clearTimeout(timer.current); };
  }, []);
  if (!setup) return <LoadState error={error} loading />;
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
  const button = (action: CopyAction, id: string, name: string, text: string | undefined) => {
    const done = result?.action === action ? result : null;
    return <Button className="btn btn-quiet plg-copy" id={id} aria-label={done ? undefined : name} onClick={() => void copy(action, text)}>
      <CopyGlyph className="i" copied={done?.ok} />
      <span aria-live="polite">{done ? (done.ok ? t('settings.updates.copied') : t('settings.updates.copyFailed')) : t('settings.plugins.outside.copy')}</span>
    </Button>;
  };
  return <SettingSection>
    <div id="cliSetup">
      <SettingRow item="page.plugins/outside" label={t('settings.plugins.outside.json')}>
        {button('json', 'copyMcpJson', t('settings.updates.copyMcpJson'), setup.json)}
      </SettingRow>
      <SettingRow item="page.plugins/outside" label={t('settings.plugins.outside.claude')}>
        {button('claudeCommand', 'copyMcpClaude', t('settings.updates.copyMcpClaude'), setup.claude)}
      </SettingRow>
      <p className="cx-sub">{t('settings.updates.mcpMigration')}</p>
    </div>
  </SettingSection>;
}
