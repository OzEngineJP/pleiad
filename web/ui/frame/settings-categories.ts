import { settingsGroups } from '../../frame-settings.mjs';
import { plusEntryCategory } from '../../plus-settings-contract.mjs';
import type { FrameState, SettingsCategory, SettingsEntry } from './types';

type Plus = FrameState['plus'];
export type SettingsRow = readonly [string, string, string, string];

/** Plus の設定の契約（ブラウザー版。web/plus-settings-contract.mjs）が項目を返している */
export const hasContract = (settings: readonly SettingsEntry[]) => settings.some(entry => entry.contract && entry.loadBody);

/** 固定の行（web/frame-settings.mjs）に無い、登録された項目 */
export const isRegistered = (entry: SettingsEntry) => !settingsGroups.some(([, , rows]) => rows.some(([id]) => id === entry.id));

/** 左の列の項目として使う ID。契約の節は <項目>/<節> として表す */
export const settingsNavId = (id: string, section?: string) => section ? `${id}/${section}` : id;

/** 左の列の項目の ID を、設定の route の path に戻す */
export const settingsNavPath = (id: string) => id.split('/');

/** 登録された項目の分類。運営者は運営者、organization はワークスペース、application は一般、hosts はホストと端末。Plus は契約の category と ID から振り分ける */
export function registeredCategory(entry: SettingsEntry): SettingsCategory {
  if (entry.group === 'operator') return 'operator';
  if (entry.group === 'organization') return 'workspace';
  if (entry.group === 'application') return 'general';
  if (entry.group === 'hosts') return 'hosts';
  if (entry.group === 'plus') return plusEntryCategory(entry);
  return 'account';
}

export function categoryOf(id: string | undefined, settings: readonly SettingsEntry[]): SettingsCategory | undefined {
  const fixed = settingsGroups.find(([, , rows]) => rows.some(([rowId]) => rowId === id));
  if (fixed) return fixed[0];
  const entry = settings.find(setting => setting.id === id);
  return entry ? registeredCategory(entry) : undefined;
}

/** 登録された項目を左の列に出さない（運営者と Plus が要る項目は、Plus にログインしているときだけ） */
export const entryHidden = (entry: SettingsEntry, plus: Plus) =>
  entry.visible === false || Boolean((entry.requiresPlus || entry.group === 'operator') && !plus.connected);

/**
 * 固定の行を出さない。ブラウザー版（Plus が配る画面）には Pleiad Plus の登録が無い。ログインしていれば、枠が組み立てるページを出す。
 * 一般（この PC の常駐）・ブラウザーは、この PC だけの設定なので、登録が無ければ出さない。
 * Plus の設定の契約があるときは、固定の「Pleiad Plus」の行の代わりに契約の項目が並ぶ。
 */
export function rowHidden(id: string, settings: readonly SettingsEntry[], plus: Plus) {
  const extension = settings.find(entry => entry.id === id);
  if ((id === 'plus' || id === 'workspace') && hasContract(settings)) return true;
  if (extension) return Boolean(extension.loadBody && (id === 'plus' || id === 'workspace') && !plus.available) || extension.visible === false
    || Boolean(extension.requiresPlus && !plus.connected);
  return id === 'plus' || id === 'workspace' ? !plus.connected : id === 'browser';
}

/** 分類の中に、左の列に出す項目があるか（無い分類は 1 段目ごと出さない） */
export function categoryEntries(category: SettingsCategory, settings: readonly SettingsEntry[], plus: Plus) {
  const rows = settingsGroups.find(([id]) => id === category)?.[2] ?? [];
  const registered = settings.filter(entry => isRegistered(entry) && registeredCategory(entry) === category);
  return {
    rows: rows.filter(([id]) => !rowHidden(id, settings, plus)),
    registered: registered.filter(entry => !entryHidden(entry, plus)),
  };
}
