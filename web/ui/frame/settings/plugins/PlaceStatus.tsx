import { useState } from 'react';
import { t } from '../../../../i18n.mjs';
import { Button } from '../../../components/Button';
import { SettingsPageLead } from '../../settings-page-slots';
import { baseName, useLoad, usePluginPlace, useStatus, type PluginsSource } from './shared';

type Entry = {
  id: string; path: string; missing?: boolean; parent?: { id: string; path: string } | null;
  changes?: { total?: number; roots?: number };
};

const same = (a: string, b: string) => {
  const key = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return key(a) === key(b);
};

/**
 * 見出しの下に出す、フォルダーの範囲の状態（プラグインの全部のタブに共通）。「この PC の設定どおり」か「…から N 件変更」と、まとめて戻す・消す。
 * 戻すのは、そのフォルダーの設定（外部 MCP・指示・Skills の表・Hooks）を全部消す（操作 removeContextPlace。確かめてから）
 */
export function PlaceStatus({ source, folder }: { source: PluginsSource; folder: string }) {
  const { data, reload } = useLoad<{ places?: Entry[] }>(source, () => source.request('contextScopes', {}), [folder]);
  const [asking, setAsking] = useState(false);
  const status = useStatus();
  const entry = data?.places?.find(item => same(item.path, folder)) ?? null;
  const total = entry?.changes?.total ?? 0;
  const roots = entry?.changes?.roots ?? 0;
  const missing = Boolean(entry?.missing);
  const from = entry?.parent ? t('context.scope.fromParent', { name: baseName(entry.parent.path) }) : t('settings.plugins.fromHost');
  const name = baseName(folder);
  if (!data) return null;
  const remove = () => status.run(async () => {
    await source.request('removeContextPlace', { place: folder });
    setAsking(false);
    await reload();
    return missing ? t('context.scope.removed', { name }) : t('context.scope.reverted', { from });
  });
  const what = [
    total - roots > 0 ? t('context.scope.confirmChanged', { count: total - roots }) : '',
    roots > 0 ? t('context.scope.confirmRoots', { count: roots }) : '',
  ].filter(Boolean).join(t('context.scope.confirmJoin'));
  return <div className="cx-place" role="group" aria-label={t('settings.plugins.placeStatus', { name })}>
    {!asking && <>
      <span className={missing ? 'cx-place-gone' : undefined}>{missing
        ? t('context.scope.missingChanges', { count: total })
        : total ? t('context.scope.changesFrom', { from, count: total }) : t('context.scope.same', { from })}</span>
      {(total > 0 || missing) && <Button className="tbtn" onClick={() => setAsking(true)}>
        {missing ? t('context.scope.removeAll') : t('context.scope.revertAll', { from })}
      </Button>}
    </>}
    {asking && <span className="cx-ask">
      <span className="q">{t('context.scope.confirmBody', { name, what: what || t('context.scope.confirmChanged', { count: 0 }) })}</span>
      <Button className="tbtn" aria-label={t('settings.plugins.close')} title={t('settings.plugins.close')} onClick={() => setAsking(false)}>×</Button>
      <Button className="btn btn-primary" onClick={() => void remove()}>{missing ? t('context.scope.confirmRemove') : t('context.scope.confirmRevert')}</Button>
    </span>}
    {status.node}
  </div>;
}

/** フォルダーの範囲を選んでいる間だけ、見出しの下にその状態を出す */
export function PluginsPlace({ source }: { source: PluginsSource }) {
  const { folder } = usePluginPlace();
  return folder ? <SettingsPageLead><PlaceStatus source={source} folder={folder} /></SettingsPageLead> : null;
}
