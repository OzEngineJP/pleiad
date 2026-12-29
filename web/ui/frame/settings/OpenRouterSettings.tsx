import { useEffect, useRef, useState } from 'react';
import type { createDeviceSettings } from '../../data/device-settings.mjs';
import { AiChoiceRow } from '../../patterns/AiChoiceRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import type { Translate } from '../types';

type Source = ReturnType<typeof createDeviceSettings>['computer'];
type Keys = Awaited<ReturnType<Source['listKeys']>>;

export function useDeviceSettingsPage<T>(source: Pick<Source, 'onChange'>, load: () => Promise<T>, enabled = true) {
  const { revision: settingsRevision } = useSettingChanges();
  const revision = useRef(0);
  // 開いている間の区切り。閉じた・source が替わった後に届いた結果は出さない
  const epoch = useRef(0);
  // まだ何も出していないうちは、後から読み直しが始まっていても、届いた結果を出す。
  // 出来事（Plus の状態など）が読み終わるより速く続くと、どの結果も古い扱いで捨てられ、ページが空のまま残るため
  const shown = useRef(false);
  const [value, setValue] = useState<T>();
  const reload = useRef(load);
  reload.current = load;
  const refresh = useRef(async () => {
    const at = ++revision.current;
    const era = epoch.current;
    const next = await reload.current();
    if (era === epoch.current && (at === revision.current || !shown.current)) {
      shown.current = true;
      setValue(next);
    }
  }).current;
  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const unsubscribe = source.onChange(() => { void refresh(); });
    return () => { epoch.current++; revision.current++; unsubscribe(); };
  }, [source, enabled, refresh, settingsRevision]);
  return { value, refresh };
}

type AiRowProps = {
  source: Pick<Source, 'choose' | 'register' | 'loginPlus' | 'openKeys'>;
  t: Translate;
  keys: Keys | null;
  refresh: () => Promise<void>;
};

/** 「使う AI」の行の値・保存・保存の知らせ */
function useAiRow({ source, t, keys, refresh }: AiRowProps, use: 'call:reply' | 'computer:decider') {
  const call = use === 'call:reply';
  const [message, setMessage] = useState('');
  async function change(run: () => Promise<unknown>, done: string) {
    try { await run(); setMessage(done); return true; }
    catch (error) {
      setMessage(t('settings.computer.saveFailed', { error: String((error as Error).message) }));
      return false;
    } finally { await refresh(); }
  }
  const choose = (id: string | null) => change(() => source.choose(use, id), call ? t('voice.settings.saved')
    : id === 'plus' ? t('apiKeys.computer.plusChosen') : id ? t('apiKeys.computer.chosen') : t('apiKeys.computer.unchosen'));
  const register = (key: string) => change(() => source.register(use, key), call ? t('voice.settings.saved') : t('apiKeys.computer.registered'));
  const row = {
    keys: keys && keys.keys.filter((key: Keys['keys'][number]) => key.provider === 'openrouter'),
    value: keys?.uses?.[use] ?? null, plus: keys?.plus, storage: keys?.storage,
    deferred: keys?.migration?.state === 'deferred' ? {} : null,
    onChoose: choose, onRegister: register, onLogin: () => { void source.loginPlus().catch(() => {}); }, openKeys: source.openKeys,
  };
  return { row, message };
}

/** 音声（通話の返事・音声入力）の「使う AI」の行 */
export function CallAiSettings(props: AiRowProps) {
  const { t } = props;
  const { row, message } = useAiRow(props, 'call:reply');
  return <>
    <AiChoiceRow item="voice" label={t('apiKeys.choice.label')} what={t('apiKeys.choice.what.call')} {...row} />
    <p className="rm-state" role="status">{message}</p>
  </>;
}

/** コンピューター（画面の待ち方）の「使う AI」の行 */
export function ScreenAiSettings(props: AiRowProps) {
  const { t } = props;
  const { row, message } = useAiRow(props, 'computer:decider');
  return <>
    <AiChoiceRow item="computerUse" label={t('apiKeys.computer.title')} help={t('apiKeys.computer.help')}
      what={t('apiKeys.choice.what.screen')} to={t('apiKeys.choice.toPerplexity')} none={{ note: t('apiKeys.computer.noneSub') }}
      whenUnusable={t('apiKeys.computer.noneSub')} {...row} />
    <p className="rm-state" role="status">{message}</p>
  </>;
}
