import { useState } from 'react';
import { t } from '../../../../i18n.mjs';
import { agentName } from '../../../../agent-brands.mjs';
import { Button } from '../../../components/Button';
import { useLoad, useStatus, type PluginsSource } from './shared';

const KINDS = ['instruction', 'skill', 'mcp'] as const;
const PLACES = ['user', 'directory'] as const;
/** 案内を閉じたことを覚える（この端末の画面だけ。設定ではない） */
const SEEN_KEY = 'pleiad.pluginSourcesNoticeSeen';

type KindValue = { user?: { sources?: string[] }; directory?: { sources?: string[] } } & Record<string, unknown>;
type View = { pluginSourcesPinned?: boolean; defaults?: { kinds?: Record<string, { value?: KindValue }> } };

const seen = () => { try { return globalThis.localStorage?.getItem(SEEN_KEY) === '1'; } catch { return false; } };
const markSeen = () => { try { globalThis.localStorage?.setItem(SEEN_KEY, '1'); } catch { /* 覚えられなくても、案内がもう 1 度出るだけ */ } };

/** 読み込み元の名前（common は Pleiad の共通の置き場） */
const sourceName = (id: string) => id === 'common' ? t('context.matrix.originCommon') : agentName(id);

/**
 * 今までの利用者が使っていた、エージェントの設定ファイルからの読み込み元の一覧と「外す」。
 * 起動の移行で書き残した人（印あり）の、この PC の範囲にだけ出す。印の無い人には何も出さない（読み込み元は自動では探さない）。
 * 外すと、指示・Skills・外部 MCP のこの PC の設定から、その読み込み元だけを抜く
 */
export function PinnedSources({ source }: { source: PluginsSource }) {
  const { data, reload } = useLoad<View>(source, () => source.request('contextSettings', {}), []);
  const status = useStatus();
  const [hidden, setHidden] = useState(seen());
  if (!data?.pluginSourcesPinned) return null;
  const kinds = data.defaults?.kinds ?? {};
  const pinned = new Map<string, number>();
  for (const kind of KINDS) {
    const value = kinds[kind]?.value;
    const ids = new Set(PLACES.flatMap(place => value?.[place]?.sources ?? []));
    for (const id of ids) pinned.set(id, (pinned.get(id) ?? 0) + 1);
  }
  const list = [...pinned.keys()];
  if (!list.length) return null;
  const remove = (id: string) => void status.run(async () => {
    // 3 つの種類の設定を、読み込み元 id だけ抜いて保存し直す（ほかの値はそのまま）
    for (const kind of KINDS) {
      const value = structuredClone(kinds[kind]?.value ?? {}) as KindValue;
      if (!PLACES.some(place => value[place]?.sources?.includes(id))) continue;
      for (const place of PLACES) if (value[place]?.sources) value[place] = { ...value[place], sources: value[place]!.sources!.filter(s => s !== id) };
      await source.request('setContextSettings', { place: null, kind, value });
    }
    await reload();
    return t('settings.plugins.pinned.removed', { name: sourceName(id) });
  });
  return <div className="cx-pinned" role="group" aria-label={t('settings.plugins.pinned.title')}>
    <div className="cx-sec"><h5 className="n">{t('settings.plugins.pinned.title')}</h5></div>
    {!hidden && <p className="cx-ask" role="status">
      <span className="q">{t('settings.plugins.pinned.notice')}</span>
      <Button className="tbtn" aria-label={t('settings.plugins.close')} title={t('settings.plugins.close')}
        onClick={() => { markSeen(); setHidden(true); }}>×</Button>
    </p>}
    <p className="cx-sub">{t('settings.plugins.pinned.note')}</p>
    <div className="cx-list" role="group" aria-label={t('settings.plugins.pinned.title')}>
      {list.map(id => <div key={id} className="cx-row" data-source={id}>
        <span className="cx-open"><span className="t"><span className="nm">{sourceName(id)}</span>
          <span className="p">{t('settings.plugins.pinned.reads', { n: pinned.get(id) })}</span></span></span>
        <Button className="tbtn" aria-label={t('settings.plugins.pinned.removeAria', { name: sourceName(id) })}
          onClick={() => remove(id)}>{t('settings.plugins.pinned.remove')}</Button>
      </div>)}
    </div>
    {status.node}
  </div>;
}
