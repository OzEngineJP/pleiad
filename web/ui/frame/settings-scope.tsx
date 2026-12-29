import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ScopeHeaderBar, type ScopeFolderItem, type SettingScope } from '../patterns/ScopeHeaderBar';

/** 範囲つきの設定の読み書きの口（#336 の settings.get・settings.set・settings.reset）と、フォルダーの候補 */
export interface SettingsScopeSource {
  hostName?: string;
  hosts?: import('./SettingsHost').SettingsHosts;
  /** クラウドが止まっている間も読み書きする口（ブラウザー版のクラウドだけ）。invoke の代わりに、節ごとの口へ通す */
  stopped?: ReturnType<typeof import('../data/stopped-settings.mjs').createStoppedSettings> | null;
  invoke: (op: string, args?: Record<string, unknown>) => Promise<any>;
  /** 設定が変わった出来事（prefs・settingsChanged）で、フォルダーの一覧の「変更 n 件」を読み直す */
  subscribe?: (listener: (event: { type?: string }) => void) => () => void;
  /** 最近の会話の場所（新しい順） */
  recentFolders?: () => readonly { value: string; hint?: string }[];
  listFolders?: (path: string) => Promise<any>;
  /** OS のフォルダー選択ダイアログ（デスクトップだけ）。選んだフォルダーの絶対パス。やめたら null */
  chooseFolder?: () => Promise<string | null | undefined>;
}

/** item は、項目ごとに層へ置く設定（自動圧縮の入切）で、その層から外す 1 項目（reset のときだけ） */
/** version: 先に読んだ設定の版（委譲の設定）。その間に変わっていればサーバーが STALE_SETTINGS で断る */
type WriteOptions = { backend?: string; reason?: string; item?: string; version?: string };

export interface SettingScopeValue {
  hostName?: string;
  scope: SettingScope;
  /** この項目で選べる範囲（上から）。scopedReset が「親の値に戻す」か「既定値に戻す」かを決めるのに使う */
  scopes: readonly SettingScope[];
  /** 範囲がフォルダーのときの絶対パス。フォルダーを選んでいないときは無い */
  folder?: string;
  get: (key: string) => Promise<any>;
  /** 別の範囲で効く値を読む（↺ の戻り先の値を出すため。停止中などで読めなければ失敗のまま投げる） */
  getAt?: (key: string, scope: SettingScope) => Promise<any>;
  set: (key: string, value: unknown, options?: WriteOptions) => Promise<any>;
  reset: (key: string, options?: WriteOptions) => Promise<any>;
  /** 範囲を切り替える（継いだ行の「アカウントで編集」） */
  choose?: (scope: SettingScope) => void;
  /** 同じ範囲で、読み書きを指した節（SettingSaves の id）の口へ通すもの */
  forSection?: (section: string) => SettingScopeValue;
}

/** 本文の中で、口をひとまとまり（SettingSaves）ごとに替えるときだけ直に使う。読むのは useSettingScope */
export const ScopeContext = createContext<SettingScopeValue | null>(null);

/** 見出しの右で選んだ範囲の値を、ページの本文が読み書きする口。範囲を持たないページでは null */
export const useSettingScope = () => useContext(ScopeContext);

const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/**
 * 帯のフォルダーの一覧。フォルダーの層に値があるフォルダー（変更の数つき）と、最近の会話の場所を合わせる。
 * 「別のフォルダーを選ぶ…」で足したフォルダーは、最初に値を変えたときに保存される（それまではこの画面の中だけ）
 */
export function useScopeFolders(source?: SettingsScopeSource, hostId?: string) {
  const [saved, setSaved] = useState<Record<string, number>>({});
  const [added, setAdded] = useState<readonly string[]>([]);
  const [owner, setOwner] = useState(hostId);
  if (owner !== hostId) {
    setOwner(hostId);
    setSaved({});
    setAdded([]);
  }
  useEffect(() => {
    if (!source) return;
    let alive = true;
    const read = () => source.invoke('settings.get', { key: 'repoDefaults' }).then(result => {
      const rows = result?.value && typeof result.value === 'object' ? result.value as Record<string, unknown> : {};
      if (alive) setSaved(Object.fromEntries(Object.entries(rows).map(([folder, row]) =>
        [folder, row && typeof row === 'object' ? Object.keys(row).length : 0])));
    }, () => {});
    read();
    const off = source.subscribe?.(event => { if (event?.type === 'settingsChanged' || event?.type === 'prefs') read(); });
    return () => { alive = false; off?.(); };
  }, [source]);
  // 道筋で指されたフォルダーを足す effect が見るので、描くたびに作り直さない
  const add = useCallback((path: string) => setAdded(list => list.includes(path) ? list : [path, ...list]), []);
  const recent = source?.recentFolders?.() ?? [];
  const recentKey = recent.map(item => item.value + '\n' + (item.hint ?? '')).join('\n');
  const folders = useMemo<ScopeFolderItem[]>(() => {
    const used = new Map(recent.map(item => [item.value, item.hint]));
    const paths = [...new Set([...added, ...recent.map(item => item.value), ...Object.keys(saved)])];
    return paths.map(path => ({ id: path, path, name: baseName(path), lastUsed: used.get(path), changeCount: saved[path] || undefined }));
    // recent は呼ぶたびに作り直されるので、中身（recentKey）で見る
  }, [added, recentKey, saved]);
  return {
    folders,
    suggestions: recent.map(item => ({ path: item.value, lastUsed: item.hint })),
    add,
  };
}

/** 選んだ範囲。folderId はフォルダーの絶対パス */
export type ScopeChoice = { scope?: SettingScope; folderId?: string };

/** 選んだ範囲（choice）のうち、このページで効くもの。無い範囲なら「この PC」（無ければ先頭） */
export const scopeOfPage = (scopes: readonly SettingScope[], choice: ScopeChoice): SettingScope =>
  choice.scope && scopes.includes(choice.scope) ? choice.scope : scopes.includes('host') ? 'host' : scopes[0];

/**
 * 範囲を持つページ。範囲の切り替え（ScopeHeaderBar）を 1 つだけ作って head に渡し、本文へ選んだ範囲を渡す。
 * 選んだ範囲（choice）は設定の画面に 1 つで、ページやタブを替えても保つ。そのページに無い範囲なら「この PC」（無ければ先頭）
 */
export function ScopedSection({ hostButton, scopes, source, folders, choice, onChoose, head = bar => bar, children }: {
  hostButton?: ReactNode;
  scopes: readonly SettingScope[];
  source?: SettingsScopeSource;
  folders: ReturnType<typeof useScopeFolders>;
  /** 省くと、この中だけで選ぶ */
  choice?: ScopeChoice;
  onChoose?: (next: ScopeChoice) => void;
  /** 見出し。範囲の切り替えを置く場所を決める */
  head?: (bar: ReactNode) => ReactNode;
  children: ReactNode;
}) {
  const [own, setOwn] = useState<ScopeChoice>({});
  const chosen = choice ?? own;
  const choose = (next: ScopeChoice) => { if (onChoose) onChoose(next); else setOwn(prev => ({ ...prev, ...next })); };
  // 本文に渡す口は、範囲が替わるまで同じものを保つ（描くたびに替えると、本文が読み直し続ける）
  const latest = useRef(choose);
  latest.current = choose;
  const group = scopes.join(',');
  const scope = scopeOfPage(scopes, chosen);
  const folder = scope === 'folder' ? (folders.folders.find(item => item.id === chosen.folderId) ?? folders.folders[0])?.path : undefined;
  const value = useMemo<SettingScopeValue>(() => {
    const where = scope === 'folder' ? { scope, folder } : { scope };
    const inSection = (section: string): SettingScopeValue => {
      const request = source?.stopped?.forSection(section);
      const invoke = (op: string, args: Record<string, unknown>, at: Record<string, unknown> = where) =>
        request ? request('invoke', { op, args: { ...args, ...at } })
          : source ? source.invoke(op, { ...args, ...at }) : Promise.reject(new Error('settings scope is not available'));
      return {
        scope, folder, hostName: source?.hostName, scopes: group.split(',') as SettingScope[], forSection: inSection,
        get: key => invoke('settings.get', { key }),
        getAt: (key, target) => invoke('settings.get', { key }, { scope: target }),
        set: (key, next, options = {}) => invoke('settings.set', { key, value: next, ...options }),
        reset: (key, options = {}) => invoke('settings.reset', { key, ...options }),
        choose: next => latest.current({ scope: next }),
      };
    };
    return inSection('');
  }, [scope, folder, source, group]);
  const addFolder = (path: string) => { folders.add(path); choose({ folderId: path }); };
  const bar = <ScopeHeaderBar hostButton={hostButton} className="settings-scope-bar" scopes={scopes} scope={scope} onScopeChange={next => choose({ scope: next })}
    folders={folders.folders} selectedFolderId={folder}
    onSelectFolder={next => choose({ folderId: next })}
    onAddFolderPath={addFolder}
    onBrowseFolder={source?.chooseFolder ? () => { void source.chooseFolder!().then(path => { if (path) addFolder(path); }, () => {}); } : undefined}
    recentSuggestions={folders.suggestions} />;
  return <ScopeContext.Provider value={value}>
    {head(bar)}
    {children}
  </ScopeContext.Provider>;
}
