import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { ScopeHeaderBar, type ScopeFolderItem, type SettingScope } from '../patterns/ScopeHeaderBar';

/** 範囲つきの設定の読み書きの口（#336 の settings.get・settings.set・settings.reset）と、フォルダーの候補 */
export interface SettingsScopeSource {
  invoke: (op: string, args?: Record<string, unknown>) => Promise<any>;
  /** 設定が変わった出来事（prefs・settingsChanged）で、フォルダーの一覧の「変更 n 件」を読み直す */
  subscribe?: (listener: (event: { type?: string }) => void) => () => void;
  /** 最近の会話の場所（新しい順） */
  recentFolders?: () => readonly { value: string; hint?: string }[];
}

/** item は、項目ごとに層へ置く設定（自動圧縮の入切）で、その層から外す 1 項目（reset のときだけ） */
type WriteOptions = { backend?: string; reason?: string; item?: string };

export interface SettingScopeValue {
  scope: SettingScope;
  /** 範囲がフォルダーのときの絶対パス。フォルダーを選んでいないときは無い */
  folder?: string;
  get: (key: string) => Promise<any>;
  set: (key: string, value: unknown, options?: WriteOptions) => Promise<any>;
  reset: (key: string, options?: WriteOptions) => Promise<any>;
}

const ScopeContext = createContext<{ value: SettingScopeValue; claim: () => void } | null>(null);

/**
 * 範囲の帯の下の本文が、帯で選んだ範囲の値を読み書きする。帯の外（範囲を持たない項目）では null。
 * 呼んだ本文があって初めて、見出しが帯になる（範囲を読まない本文の上に帯を出し、選んだ範囲と違う層へ書かせないため）
 */
export function useSettingScope() {
  const context = useContext(ScopeContext);
  const claim = context?.claim;
  useLayoutEffect(() => { claim?.(); }, [claim]);
  return context?.value ?? null;
}

const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/**
 * 帯のフォルダーの一覧。フォルダーの層に値があるフォルダー（変更の数つき）と、最近の会話の場所を合わせる。
 * 「別のフォルダーを選ぶ…」で足したフォルダーは、最初に値を変えたときに保存される（それまではこの画面の中だけ）
 */
export function useScopeFolders(source?: SettingsScopeSource) {
  const [saved, setSaved] = useState<Record<string, number>>({});
  const [added, setAdded] = useState<readonly string[]>([]);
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
    add: (path: string) => setAdded(list => list.includes(path) ? list : [path, ...list]),
  };
}

interface ScopedHeadingProps {
  scopes: readonly SettingScope[];
  source?: SettingsScopeSource;
  folders: ReturnType<typeof useScopeFolders>;
  title: ReactNode;
  icon: ReactNode;
  /** 本文が範囲を読むまでの見出し（印つき） */
  heading: ReactNode;
  children: ReactNode;
}

/**
 * 範囲を持つ項目の見出し。本文が useSettingScope を呼んだら、範囲を切り替える帯（ScopeHeaderBar）を見出しにし、
 * 本文へ選んだ範囲を渡す。最初はこの PC。呼ばない本文のあいだは、ほかの項目と同じ見出しのまま
 */
export function ScopedSection({ scopes, source, folders, title, icon, heading, children }: ScopedHeadingProps) {
  const [claimed, setClaimed] = useState(false);
  const claim = useCallback(() => setClaimed(true), []);
  const [scope, setScope] = useState<SettingScope>(scopes.includes('host') ? 'host' : scopes[0]);
  const [folderId, setFolderId] = useState<string>();
  const folder = scope === 'folder' ? (folders.folders.find(item => item.id === folderId) ?? folders.folders[0])?.path : undefined;
  const value = useMemo<SettingScopeValue>(() => {
    const where = scope === 'folder' ? { scope, folder } : { scope };
    const invoke = (op: string, args: Record<string, unknown>) =>
      source ? source.invoke(op, { ...args, ...where }) : Promise.reject(new Error('settings scope is not available'));
    return {
      scope, folder,
      get: key => invoke('settings.get', { key }),
      set: (key, next, options = {}) => invoke('settings.set', { key, value: next, ...options }),
      reset: (key, options = {}) => invoke('settings.reset', { key, ...options }),
    };
  }, [scope, folder, source]);
  const context = useMemo(() => ({ value, claim }), [value, claim]);
  return <ScopeContext.Provider value={context}>
    {claimed
      ? <ScopeHeaderBar className="settings-scope-band" scopes={scopes} scope={scope} onScopeChange={setScope}
        title={title} icon={icon}
        folders={folders.folders} selectedFolderId={folder}
        onSelectFolder={setFolderId}
        onAddFolderPath={path => { folders.add(path); setFolderId(path); }}
        recentSuggestions={folders.suggestions} />
      : heading}
    {children}
  </ScopeContext.Provider>;
}
