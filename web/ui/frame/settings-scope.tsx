import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ScopeHeaderBar, type ScopeFolderItem, type SettingScope } from '../patterns/ScopeHeaderBar';

/** 範囲つきの設定の読み書きの口（#336 の settings.get・settings.set・settings.reset）と、フォルダーの候補 */
export interface SettingsScopeSource {
  stopped?: ReturnType<typeof import('../data/stopped-settings.mjs').createStoppedSettings> | null;
  invoke: (op: string, args?: Record<string, unknown>) => Promise<any>;
  /** 設定が変わった出来事（prefs・settingsChanged）で、フォルダーの一覧の「変更 n 件」を読み直す */
  subscribe?: (listener: (event: { type?: string }) => void) => () => void;
  /** 最近の会話の場所（新しい順） */
  recentFolders?: () => readonly { value: string; hint?: string }[];
  /** OS のフォルダー選択ダイアログ（デスクトップだけ）。選んだフォルダーの絶対パス。やめたら null */
  chooseFolder?: () => Promise<string | null | undefined>;
}

/** item は、項目ごとに層へ置く設定（自動圧縮の入切）で、その層から外す 1 項目（reset のときだけ） */
/** version: 先に読んだ設定の版（委譲の設定）。その間に変わっていればサーバーが STALE_SETTINGS で断る */
type WriteOptions = { backend?: string; reason?: string; item?: string; version?: string };

export interface SettingScopeValue {
  scope: SettingScope;
  /** この項目で選べる範囲（上から）。scopedReset が「親の値に戻す」か「既定値に戻す」かを決めるのに使う */
  scopes: readonly SettingScope[];
  /** 範囲がフォルダーのときの絶対パス。フォルダーを選んでいないときは無い */
  folder?: string;
  get: (key: string) => Promise<any>;
  set: (key: string, value: unknown, options?: WriteOptions) => Promise<any>;
  reset: (key: string, options?: WriteOptions) => Promise<any>;
}

/** 本文が呼ぶと、その項目を「範囲を読む項目」にする。戻り値は取り消し（本文が外れたとき） */
export const useCurrentScope = () => useContext(ScopeContext)?.value;
const ScopeContext = createContext<{ value: SettingScopeValue; claim: () => () => void } | null>(null);

/**
 * 範囲の帯の下の本文が、帯で選んだ範囲の値を読み書きする。帯の外（範囲を持たない項目）では null。
 * 呼んだ本文があって初めて、見出しが帯になる（範囲を読まない本文の上に帯を出し、選んだ範囲と違う層へ書かせないため）
 */
export function useSettingScope() {
  const context = useContext(ScopeContext);
  const claim = context?.claim;
  useLayoutEffect(() => claim?.(), [claim]);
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

type Chosen = { scope?: SettingScope; folderId?: string };
/** 範囲を読む本文を持つ項目（項目の ID → 本文が範囲を読んでいる数・ページの中の並び） */
type Claims = Record<string, { n: number; index: number }>;

/**
 * 1 枚のページで選んだ範囲。同じ範囲の選択肢（scopes）を持つ項目は、1 つの範囲と 1 つの帯を分け合う
 * （画面ごとに別の範囲を持たない）。選択肢が違う項目は別の組になる
 */
export function useScopePages() {
  const [chosen, setChosen] = useState<Record<string, Chosen>>({});
  const [claims, setClaims] = useState<Record<string, Claims>>({});
  const choose = useCallback((group: string, next: Chosen) => setChosen(all => ({ ...all, [group]: { ...all[group], ...next } })), []);
  const claim = useCallback((group: string, id: string, index: number) => {
    setClaims(all => {
      const mine = all[group]?.[id];
      return { ...all, [group]: { ...all[group], [id]: { n: (mine?.n ?? 0) + 1, index } } };
    });
    return () => setClaims(all => {
      const mine = all[group]?.[id];
      if (!mine) return all;
      const rest = { ...all[group] };
      if (mine.n > 1) rest[id] = { ...mine, n: mine.n - 1 }; else delete rest[id];
      return { ...all, [group]: rest };
    });
  }, []);
  return useMemo(() => ({ chosen, claims, choose, claim }), [chosen, claims, choose, claim]);
}
export type ScopePages = ReturnType<typeof useScopePages>;

/** 帯を置く場所（ScopeRun の上端）。同じ範囲の項目が続く間、帯はここに貼りつき、その間のどの項目の本文を読んでいても見える */
const BandSlotContext = createContext<HTMLElement | null | undefined>(undefined);

/**
 * 同じ範囲の選択肢を持つ項目の連なり（AppFrame が組む）。帯は連なりの上端の枠（settings-scope-slot）に入り、連なりの間は
 * 本文を送っても上に貼りつく。節の中に置くと、その節を過ぎたところで帯も外れてしまう
 */
export function ScopeRun({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return <div className="settings-scope-run">
    <div className="settings-scope-slot" ref={setSlot} />
    <BandSlotContext.Provider value={slot}>{children}</BandSlotContext.Provider>
  </div>;
}

interface ScopedHeadingProps {
  scopes: readonly SettingScope[];
  source?: SettingsScopeSource;
  folders: ReturnType<typeof useScopeFolders>;
  title: ReactNode;
  icon: ReactNode;
  /** 本文が範囲を読むまでの見出し（印つき） */
  heading: ReactNode;
  /** ページ全体で選んだ範囲を分け合うときの組。無ければこの項目だけの範囲 */
  pages?: ScopePages;
  /** 範囲を分け合う項目が 2 つ以上あるページの帯の題（分類の名前）。無ければ帯はこの項目の見出し */
  pageTitle?: ReactNode | ((current: { scope: SettingScope }) => ReactNode);
  /** 帯の右に出すもの（フォルダーの範囲の「変更 n 件・戻す」など）。帯を出す項目のものだけが使われる */
  bandActions?: (current: { scope: SettingScope; folder?: string }) => ReactNode;
  /** 項目の ID と、ページの中の並び（帯は、本文が範囲を読む最初の項目に出す） */
  id?: string;
  index?: number;
  children: ReactNode;
}

/**
 * 範囲を持つ項目の見出し。本文が useSettingScope を呼んだら、範囲を切り替える帯（ScopeHeaderBar）を見出しにし、
 * 本文へ選んだ範囲を渡す。最初はこの PC。呼ばない本文のあいだは、ほかの項目と同じ見出しのまま。
 * pages を渡すと、同じ scopes の項目は範囲を分け合い、帯は本文が範囲を読む最初の項目の見出しに 1 つだけ出る（ほかは帯の無い見出し）
 */
export function ScopedSection({ scopes, source, folders, title, icon, heading, pages, pageTitle, bandActions, id = '', index = 0, children }: ScopedHeadingProps) {
  const group = scopes.join(',');
  const [own, setOwn] = useState<Chosen>({});
  const [ownClaims, setOwnClaims] = useState(0);
  const shared = pages?.chosen[group] ?? own;
  const scope: SettingScope = shared.scope && scopes.includes(shared.scope) ? shared.scope : scopes.includes('host') ? 'host' : scopes[0];
  const folderId = shared.folderId;
  const folder = scope === 'folder' ? (folders.folders.find(item => item.id === folderId) ?? folders.folders[0])?.path : undefined;
  const pageChoose = pages?.choose;
  const pageClaim = pages?.claim;
  const choose = useCallback((next: Chosen) => { if (pageChoose) pageChoose(group, next); else setOwn(prev => ({ ...prev, ...next })); },
    [pageChoose, group]);
  const claim = useCallback(() => {
    if (pageClaim) return pageClaim(group, id, index);
    setOwnClaims(n => n + 1);
    return () => setOwnClaims(n => n - 1);
  }, [pageClaim, group, id, index]);
  const claimed = pages ? pages.claims[group] ?? {} : {};
  const claimedHere = pages ? Boolean(claimed[id]) : ownClaims > 0;
  // 帯を出す項目: 同じ組で本文が範囲を読む項目のうち、ページの上から数えて最初のもの
  const holder = pages
    ? Object.entries(claimed).sort((a, b) => a[1].index - b[1].index)[0]?.[0] === id
    : true;
  const value = useMemo<SettingScopeValue>(() => {
    const where = scope === 'folder' ? { scope, folder } : { scope };
    const invoke = (op: string, args: Record<string, unknown>) =>
      source?.stopped ? source.stopped.forSection(id)('invoke', { op, args: { ...args, ...where } })
        : source ? source.invoke(op, { ...args, ...where }) : Promise.reject(new Error('settings scope is not available'));
    return {
      scope, folder, scopes: group.split(',') as SettingScope[],
      get: key => invoke('settings.get', { key }),
      set: (key, next, options = {}) => invoke('settings.set', { key, value: next, ...options }),
      reset: (key, options = {}) => invoke('settings.reset', { key, ...options }),
    };
  }, [scope, folder, source, group, id]);
  const context = useMemo(() => ({ value, claim }), [value, claim]);
  const slot = useContext(BandSlotContext);
  const showBand = claimedHere && holder;
  // 帯の題は範囲ごとに変えられる（bandActions と同じく、範囲を受け取る関数でも渡せる）
  const bandTitle = typeof pageTitle === 'function' ? pageTitle({ scope }) : pageTitle;
  const band = showBand
    ? <ScopeHeaderBar className="settings-scope-band" scopes={scopes} scope={scope} onScopeChange={next => choose({ scope: next })}
      title={bandTitle ?? title} icon={bandTitle ? undefined : icon}
      folders={folders.folders} selectedFolderId={folder}
      onSelectFolder={next => choose({ folderId: next })}
      onAddFolderPath={path => { folders.add(path); choose({ folderId: path }); }}
      onBrowseFolder={source?.chooseFolder ? () => {
        void source.chooseFolder!().then(path => { if (path) { folders.add(path); choose({ folderId: path }); } }, () => {});
      } : undefined}
      actions={bandActions?.({ scope, folder })}
      recentSuggestions={folders.suggestions} />
    : null;
  // 連なりの中では帯を上端の枠へ出す（枠の node が付くまでの一瞬は出さない）。枠が無い使い方では、これまでどおり見出しの位置
  const placed = slot === undefined ? band : band && slot ? createPortal(band, slot) : null;
  return <ScopeContext.Provider value={context}>
    {placed}
    {showBand ? bandTitle && heading : heading}
    {children}
  </ScopeContext.Provider>;
}
