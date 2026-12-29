import { t } from '../../../../i18n.mjs';
import { agentName } from '../../../../agent-brands.mjs';
import { Button } from '../../../components/Button';
import { SettingSection } from '../../../patterns/SettingSection';
import { AgentMark, PluginRow, RowGlyph, useLoad, useStatus, type PluginsSource } from './shared';

const KINDS = ['instruction', 'skill', 'mcp'] as const;
const PLACES = ['user', 'directory'] as const;

type KindValue = { user?: { sources?: string[] }; directory?: { sources?: string[] } } & Record<string, unknown>;
type View = { pluginSourcesPinned?: boolean; defaults?: { kinds?: Record<string, { value?: KindValue }> } };

/** 読み込み元の名前（common は Pleiad の共通の置き場） */
const sourceName = (id: string) => id === 'common' ? t('context.matrix.originCommon') : agentName(id);
const kindName = (kind: typeof KINDS[number]) => (kind === 'instruction' ? t('settings.plugins.kind.instruction')
  : kind === 'skill' ? t('settings.plugins.kind.skill') : t('settings.plugins.kind.mcp'));

/**
 * 今までの利用者が使っていた、エージェントの設定ファイルからの読み込み元の一覧と「外す」。
 * 起動の移行で書き残した人（印あり）の、この PC の範囲にだけ出す。印の無い人には何も出さない（読み込み元は自動では探さない）。
 * 外すと、指示・Skills・外部 MCP のこの PC の設定から、その読み込み元だけを抜く
 */
export function PinnedSources({ source }: { source: PluginsSource }) {
  const { data, reload } = useLoad<View>(source, () => source.request('contextSettings', {}), []);
  const status = useStatus();
  if (!data?.pluginSourcesPinned) return null;
  const kinds = data.defaults?.kinds ?? {};
  const pinned = new Map<string, string[]>();
  for (const kind of KINDS) {
    const value = kinds[kind]?.value;
    const ids = new Set(PLACES.flatMap(place => value?.[place]?.sources ?? []));
    for (const id of ids) pinned.set(id, [...(pinned.get(id) ?? []), kindName(kind)]);
  }
  // 全部外したときも、外した知らせは消さずに残す
  if (!pinned.size) return status.node;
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
  return <SettingSection title={t('settings.plugins.pinned.title')} help={t('settings.plugins.pinned.note')}>
    <div className="cx-list" role="group" aria-label={t('settings.plugins.pinned.title')}>
      {[...pinned].map(([id, reads]) => <PluginRow key={id} data-source={id} name={sourceName(id)}
        icon={<span className={`plg-logo be-${id}`}>{id === 'common' ? <RowGlyph name="folder" /> : <AgentMark agent={id} />}</span>}
        sub={reads.join(t('settings.plugins.kind.join'))}>
        <Button className="btn" aria-label={t('settings.plugins.pinned.removeAria', { name: sourceName(id) })}
          onClick={() => remove(id)}>{t('settings.plugins.pinned.remove')}</Button>
      </PluginRow>)}
    </div>
    {status.node}
  </SettingSection>;
}
