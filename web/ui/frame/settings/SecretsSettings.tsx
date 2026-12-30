import { useHostView } from '../SettingsHost';
// 設定 › 秘密情報と変数。人が預けた値を「秘密情報と変数」「API キー」「サイトのログイン」の 3 つの節に並べる。
// 保存先は「アカウント」（ほかの PC にも渡る）と「この PC」。同じ名前が両方にあれば、この PC のものが勝つ（上書き）。
// 値は画面に出さない（変数の値だけは出す）。入力欄に打った値は送って捨てる。状態はホストが持つ（secrets.list・apiKeys.list）。
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '../../components/Button';
import { Radio } from '../../components/Input';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { HelpTip } from '../../patterns/HelpTip';
import { SettingResetButton, SettingRow } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingSection } from '../../patterns/SettingSection';
import { useShows } from '../../patterns/useShows';
import { WarnMark } from '../../patterns/WarnMark';
import type { createSettingsConnection } from '../../data/settings-connection.mjs';
import type { createSecretStorageWatch } from '../../data/secret-storage-watch.mjs';
import { providerName } from '../../../api-keys-model.mjs';
import { whenText } from '../../../client-format.mjs';
import { fmt } from '../../../i18n.mjs';
import { useSettingScope } from '../settings-scope';
import type { Translate } from '../types';
import { shortPath } from './plugins/DocPeek';
import { AskBox, CloseButton, RowGlyph, useStatus } from './plugins/shared';
import { ImportDialog, ItemDialog } from './SecretsDialogs';
import './secrets-settings.css';
import {
  FOLD_AT, FOLD_SHOWN, MASK, PROVIDER_CHOICES, arrangeRows, draftOf, draftSaveError, emptyDraft, labelOf, layerOf, nothingToSave, rowTitle, saveArgs,
  scopeText, useEffectText, useLabel, usePage,
  type ApiKeyInfo, type ApiUse, type Draft, type Kind, type Layer, type Row, type Scope, type ShownRow,
} from './secrets-view';

type Request = (command: string, args?: unknown) => Promise<any>;

export type SecretsSettingsOptions = {
  request: Request;
  subscribe: ReturnType<typeof createSettingsConnection>['subscribe'];
  /** 保存の状態（暗号化できていないときだけページの先頭に警告を出す。無ければ出さない） */
  storage?: ReturnType<typeof createSecretStorageWatch>;
  /** 設定 › エージェント設定の接続先の面を開く */
  openEndpoints?: (agent: string) => void;
  /** 使っている所の設定のページ（voice・computer・delegation）を開く */
  openPage?: (page: string) => void;
  /** 最近の会話のフォルダー（渡す場所の候補） */
  recentFolders?: () => string[];
  /** デスクトップのフォルダー選択。ブラウザー版には無く、パスを打つ */
  chooseFolder?: () => Promise<string | null>;
};

interface Loaded {
  rows: Row[];
  keys: ApiKeyInfo[];
  broken: boolean;
  account: { broken: boolean; otherOwner: boolean };
  deferred: 'locked' | 'other' | null;
  guide: { provider: string; keyIds: string[] } | null;
}

type Dialog =
  | { type: 'add'; kind: Kind }
  | { type: 'edit'; row: Row; draft?: Draft; error?: string }
  | { type: 'leave'; row: Row; draft: Draft }
  | { type: 'release'; row: Row; under: Row | undefined }
  | { type: 'delete'; row: Row }
  | { type: 'import' }
  | { type: 'merge' };

interface CheckRow { use: ApiUse; state: 'run' | 'ok' | 'ng'; text: string }
interface Checks { title: string; done: boolean; rows: CheckRow[]; summary: string }

const noStorage = { getSnapshot: () => null, subscribe: () => () => {} };

/** 暗号化できない原因（storage.cause）ごとの説明と直し方。直し方が無い原因（Windows・macOS の保管庫の不具合）は出さない */
function causeLines(cause: string | undefined, t: Translate): [string, string | null] {
  if (cause === 'noKeyring') return [t('secrets.unencrypted.noKeyring'), t('secrets.unencrypted.fixKeyring')];
  if (cause === 'noElectron') return [t('secrets.unencrypted.noElectron'), t('secrets.unencrypted.fixDesktop')];
  return [t('secrets.unencrypted.unavailable'), null];
}

const errorText = (e: unknown) => (e as Error)?.message ?? String(e);

export function SecretsSettings({ options, t }: { options: SecretsSettingsOptions; t: Translate }) {
  const shows = useShows();
  const host = useHostView();
  const band = useSettingScope();
  const layer: Layer = layerOf(band?.scope ?? 'host');
  const atHost = (title: string) => host.button && layer === 'host' ? title + ' · ' + host.name : title;
  const { request, subscribe, openEndpoints, openPage, recentFolders, chooseFolder } = options;
  const watch = options.storage ?? noStorage;
  const storage = useSyncExternalStore(watch.subscribe, watch.getSnapshot);
  const { revision, stopped } = useSettingChanges();
  const [data, setData] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const { node: statusNode, say, clear } = useStatus();
  const [checks, setChecks] = useState<Checks | null>(null);
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [keep, setKeep] = useState('');
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  const version = useRef(0);
  const alive = useRef(true);
  const latest = useRef<Loaded | null>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const invoke = useCallback((op: string, args: Record<string, unknown> = {}) => request('invoke', { op, args }), [request]);

  const load = useCallback(async (): Promise<Loaded | null> => {
    const mine = ++version.current;
    try {
      const [list, keyList] = await Promise.all([invoke('secrets.list'), invoke('apiKeys.list')]);
      if (!alive.current || mine !== version.current) return latest.current;
      if (!Array.isArray(keyList?.keys)) throw new Error('apiKeys.list');
      const keys = keyList.keys as ApiKeyInfo[];
      const deferred = keyList.migration?.state === 'deferred' ? (keyList.migration.reason === 'locked' ? 'locked' : 'other') : null;
      const guideKeys = keyList.guide?.keyIds?.filter((id: string) => keys.some(key => key.id === id)) ?? [];
      const next: Loaded = {
        rows: Array.isArray(list?.rows) ? list.rows : [],
        keys,
        broken: Boolean(list?.broken),
        account: { broken: Boolean(list?.account?.broken), otherOwner: Boolean(list?.account?.otherOwner) },
        deferred,
        guide: !deferred && guideKeys.length > 1 ? { provider: keyList.guide.provider, keyIds: guideKeys } : null,
      };
      latest.current = next;
      setData(next);
      setLoadError('');
      return next;
    } catch (e) {
      if (alive.current && mine === version.current) setLoadError(t('apiKeys.loadFailed', { error: errorText(e) }));
      return latest.current;
    }
  }, [invoke, t]);

  useEffect(() => {
    void load();
    const off = subscribe((event: { type?: string }) => {
      if (alive.current && (event?.type === 'apiKeysChanged' || event?.type === 'secretsChanged')) void load();
    });
    return () => { off(); };
  }, [load, subscribe, revision]);

  const keyOf = (id: string) => data?.keys.find(key => key.id === id);
  const providerLabel = (provider?: string) => providerName(provider) || provider || t('apiKeys.unnamed');
  const titleOf = (row: Row) => rowTitle(row, providerLabel);
  const rows = (data?.rows ?? []).filter(row => !(data?.deferred && row.kind === 'apiKey'));
  const shown = arrangeRows(rows, layer, titleOf);
  const recent = recentFolders?.() ?? [];
  const failed = (e: unknown) => say(t('apiKeys.failed', { error: errorText(e) }), true);
  const close = () => setDialog(null);

  // ---- 確かめ直し（API キーの値を差し替えた後・まとめた後）
  async function runChecks(keyId: string, title: string, fresh: Loaded | null) {
    const uses = (fresh ?? latest.current)?.keys.find(key => key.id === keyId)?.uses ?? [];
    const results: CheckRow[] = [];
    const publish = (done: boolean, summary = '') => alive.current && setChecks({ title, done, rows: [...results], summary });
    clear();
    publish(false);
    let keyCheck: { ok?: boolean } | null = null;
    for (const use of uses) {
      const row: CheckRow = { use, state: 'run', text: t('apiKeys.result.checking') };
      results.push(row);
      publish(false);
      try {
        if (use.kind === 'endpoint') {
          const r = await invoke('compatEndpoints.recheck', { id: use.id });
          Object.assign(row, r.ok ? { state: 'ok', text: t('apiKeys.result.endpointOk', { count: r.models?.length ?? 0 }) }
            : { state: 'ng', text: t('apiKeys.result.endpointFailed', { error: r.error ?? '' }) });
        } else {
          keyCheck ??= await invoke('apiKeys.check', { id: keyId });
          Object.assign(row, keyCheck?.ok === false ? { state: 'ng', text: t('apiKeys.result.keyFailed') } : { state: 'ok', text: t('apiKeys.result.keyOk') });
        }
      } catch (e) { Object.assign(row, { state: 'ng', text: t('apiKeys.result.error', { error: errorText(e) }) }); }
      publish(false);
    }
    const ng = results.filter(row => row.state === 'ng').length;
    const summary = !results.length ? t('apiKeys.result.noUses')
      : ng ? t('apiKeys.result.partial', { total: results.length, ok: results.length - ng, ng }) : t('apiKeys.result.all', { total: results.length });
    publish(true, summary);
    await load();
  }

  // ---- 追加・編集
  async function saveApiKey(draft: Draft, row: Row | undefined) {
    const value = draft.value.trim();
    // 使い道（環境変数・メモ）は、開いた時点から変えた項目だけ送る
    const changed = saveArgs(draft, row?.id, row ? draftOf(row) : undefined);
    const uses: Record<string, unknown> = {};
    if ('env' in changed) uses.env = changed.env;
    if ('note' in changed) uses.note = changed.note;
    let id = row?.id;
    if (!id) {
      const created = await request('setApiKey', { provider: draft.provider, label: draft.provider === 'custom' ? draft.customName.trim() : '', key: value });
      id = created.id as string;
    } else if (value) {
      await request('setApiKey', { id, key: value });
    }
    if (row ? Object.keys(uses).length : uses.env || uses.note) await invoke('secrets.setUses', { id, ...uses });
    const fresh = await load();
    const info = fresh?.keys.find(key => key.id === id);
    const name = info?.label || providerLabel(draft.provider);
    if (!stopped) close();
    if (row) {
      if (value) await runChecks(id, t('apiKeys.replace.done', { name }), fresh);
      else say(t('secrets.edit.saved', { name }));
      return;
    }
    if (info?.checkable) {
      setChecking(was => new Set(was).add(id!));
      try { await invoke('apiKeys.check', { id }); } catch { /* 確かめられなくても登録はできている */ }
      const done = await load();
      setChecking(was => { const next = new Set(was); next.delete(id!); return next; });
      const key = done?.keys.find(item => item.id === id);
      const ng = key?.lastCheck?.ok === false;
      say(ng ? t('apiKeys.add.registeredFailed', { name }) : t('apiKeys.add.registeredChecked', { name }), ng);
    } else {
      say(t('secrets.add.done', { name }));
    }
  }

  async function saveItem(draft: Draft, row: Row | undefined, leaveAccount = false) {
    if (draft.kind === 'apiKey') { await saveApiKey(draft, row); return; }
    const args = saveArgs(draft, row?.id, row ? draftOf(row) : undefined);
    if (leaveAccount) args.leaveAccount = true;
    const name = labelOf(draft) || (row ? titleOf(row) : '');
    // 変えた項目が無ければ送らない
    if (!(row && nothingToSave(args))) {
      await invoke('secrets.save', args);
      await load();
    }
    if (!stopped) close();
    say(row ? t('secrets.edit.saved', { name }) : t('secrets.add.done', { name }));
  }

  /** アカウントからこの PC へ移すときは、ほかの PC から消えることを確かめてから送り直す */
  async function submitItem(draft: Draft, row: Row | undefined) {
    if (stopped) close();
    try { await saveItem(draft, row); }
    catch (e) {
      if ((e as { code?: string })?.code === 'LEAVES_ACCOUNT' && row) { setDialog({ type: 'leave', row, draft }); return; }
      throw e;
    }
  }

  /** 「ほかの PC から消えます」の確認。送っている間はもう一度押せない。失敗したら、入れた下書きのまま編集に戻して理由を出す */
  async function confirmLeave(row: Row, draft: Draft) {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    try { await saveItem(draft, row, true); }
    catch (e) { if (alive.current) setDialog({ type: 'edit', row, draft, error: draftSaveError(e, draft, t) }); }
    finally { leavingRef.current = false; if (alive.current) setLeaving(false); }
  }

  async function importEntries(entries: { name: string; value: string; secret: boolean }[], scope: Scope, overwrite: boolean) {
    if (stopped) close();
    const r = await invoke('secrets.import', { entries, scope, overwrite, layer });
    await load();
    if (!stopped) close();
    say(t('secrets.import.done', { created: r.created.length, updated: r.updated.length, skipped: r.skipped.length }));
  }

  // ---- 上書きをやめる・削除・確かめる・まとめる
  async function release(row: Row) {
    try { await invoke('secrets.delete', { id: row.id }); await load(); close(); say(t('secrets.release.done', { name: titleOf(row) })); }
    catch (e) { close(); failed(e); }
  }

  async function remove(row: Row) {
    const name = titleOf(row);
    const key = row.kind === 'apiKey' ? keyOf(row.id) : undefined;
    const uses = key?.uses ?? [];
    try {
      if (row.kind === 'apiKey') await request('deleteApiKey', { id: row.id }); else await invoke('secrets.delete', { id: row.id });
      if (checks && row.kind === 'apiKey') setChecks(null);
      await load();
      close();
      say(uses.length
        ? t('apiKeys.delete.doneWithUses', { name, uses: uses.map(use => useLabel(use, t)).join(t('apiKeys.listSeparator')) })
        : row.kind === 'apiKey' ? t('apiKeys.delete.done', { name }) : t('secrets.delete.done', { name }));
    } catch (e) { close(); failed(e); }
  }

  async function check(row: Row) {
    setChecking(was => new Set(was).add(row.id));
    clear();
    try {
      const r = await invoke('apiKeys.check', { id: row.id });
      await load();
      const name = titleOf(row);
      say(r.ok === false ? t('apiKeys.check.failed', { name }) : t('apiKeys.check.ok', { name }), r.ok === false);
    } catch (e) { failed(e); }
    setChecking(was => { const next = new Set(was); next.delete(row.id); return next; });
  }

  async function keepAll() {
    try { await request('resolveApiKeyGuide', { keep: null }); say(t('apiKeys.guide.kept')); await load(); }
    catch (e) { failed(e); }
  }

  async function merge() {
    if (!keep) return;
    try {
      await request('resolveApiKeyGuide', { keep });
      const fresh = await load();
      close();
      const info = fresh?.keys.find(key => key.id === keep);
      await runChecks(keep, t('apiKeys.guide.merged', { name: info ? (info.label || providerLabel(info.provider)) : '' }), fresh);
    } catch (e) { close(); failed(e); }
  }

  const openUse = (use: ApiUse) => {
    if (use.kind === 'endpoint') openEndpoints?.(use.agent ?? '');
    else openPage?.(usePage(use, t).path);
  };

  // ---- 行
  function usesList(row: Row): ReactNode {
    const uses = keyOf(row.id)?.uses ?? row.uses ?? [];
    if (!uses.length) return t('apiKeys.uses.none');
    const fold = uses.length >= FOLD_AT + 1;
    const open = expanded.has(row.id);
    const list = fold && !open ? uses.slice(0, FOLD_SHOWN) : uses;
    return <>
      {t('secrets.row.usedBy')}
      <span className="secrets-uses" role="list" aria-label={t('apiKeys.uses.aria', { name: titleOf(row) })}>
        {list.map((use, index) => <span role="listitem" key={`${use.kind}:${use.id ?? index}`}>
          <Button className="secrets-link" title={t('apiKeys.uses.open', { page: usePage(use, t).name })}
            onClick={() => openUse(use)}>{useLabel(use, t)}</Button>
        </span>)}
        {fold && <span role="listitem"><Button className="secrets-link" aria-expanded={open}
          onClick={() => setExpanded(was => { const next = new Set(was); if (open) next.delete(row.id); else next.add(row.id); return next; })}>
          {open ? t('apiKeys.uses.less') : t('apiKeys.uses.more', { count: uses.length - FOLD_SHOWN })}</Button></span>}
      </span>
    </>;
  }

  /** キーを確かめた結果。使えないときだけ強い字にする */
  function checkText(key: ApiKeyInfo): ReactNode {
    const last = key.lastCheck;
    if (!last) return key.checkable ? t('secrets.row.unchecked') : null;
    const when = fmt.dateTime(last.at, { month: 'numeric', day: 'numeric' });
    if (last.ok) return t('secrets.row.checked', { when });
    return <b className="secrets-strong">{last.code === 'invalid' ? t('secrets.row.rejected', { when }) : t('secrets.row.unreachable', { when })}</b>;
  }

  /** この PC で上書きした行の、アカウントの側の行と、見せてよい値（変数だけ） */
  const underOf = (row: Row) => (row.overrides?.length ? rows.find(other => other.id === row.overrides![0]) : undefined);
  const accountValue = (row: Row) => { const under = underOf(row); return under?.kind === 'var' ? under.value : undefined; };

  function subLine(item: ShownRow): ReactNode {
    const { row, state } = item;
    const parts: ReactNode[] = [];
    if (row.kind === 'secret') parts.push(t('secrets.row.secret'));
    if (row.kind === 'var') parts.push(t('secrets.kinds.var.name'));
    if (row.kind === 'apiKey') {
      // 自分で名前を付けた提供元は、見出しがその名前
      if (row.provider !== 'custom') parts.push(providerLabel(row.provider));
      const key = keyOf(row.id);
      const checked = checking.has(row.id) ? t('apiKeys.checking') : key && checkText(key);
      if (checked) parts.push(checked);
    }
    if (row.kind === 'login') {
      if (row.username) parts.push(row.username);
      if (row.sites?.length) parts.push(row.sites.join(', '));
    }
    // 表示名と環境変数の名前が違うときは、見出しに出ていないほうを足す
    if (row.env && row.kind === 'login') parts.push(t('secrets.row.envName', { name: row.env.name }));
    else if (row.env && row.kind !== 'apiKey' && row.label !== row.env.name) parts.push(t('secrets.row.label', { name: row.label }));
    // API キーは、自分で付けた名前（提供元の名前のままでない）が環境変数の名前と違うときだけ足す
    else if (row.env && row.kind === 'apiKey' && row.label && row.label !== row.provider && row.label !== row.env.name) parts.push(t('secrets.row.label', { name: row.label }));
    if (row.env) parts.push(shortPath(scopeText(row.env.scope, t)));
    else if (row.kind === 'secret' || row.kind === 'var') parts.push(t('secrets.row.noEnv'));
    if (row.lastUse?.at) {
      const when = new Date(row.lastUse.at).getFullYear() === new Date().getFullYear() ? whenText(row.lastUse.at)
        : fmt.dateTime(row.lastUse.at, { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      // どのサイトで使ったかは、登録したサイトが同じ 1 つなら左に出ている
      parts.push(row.lastUse.site && !(row.sites?.length === 1 && row.sites[0] === row.lastUse.site)
        ? t('secrets.uses.lastUseAt', { when, site: row.lastUse.site }) : t('secrets.uses.lastUse', { when }));
    }
    if (row.note) parts.push(row.note);
    if (row.by === 'ai') parts.push(t('secrets.card.byAi'));
    if (state === 'own' && row.overrides?.length) {
      const value = accountValue(row);
      parts.push(host.remote ? t('settingsHost.overrides', { name: host.name ?? '' }) : value === undefined ? t('secrets.row.overrides') : t('secrets.row.overridesValue', { value }));
    }
    if (state === 'overridden' || item.overridden) parts.push(t('secrets.row.overridden'));
    if (row.kind === 'apiKey') parts.push(usesList(row));
    return parts.map((part, index) => <span key={index}>{index ? ' · ' : ''}{part}</span>);
  }

  function renderRow(item: ShownRow) {
    const { row, state } = item;
    const name = titleOf(row);
    const inherited = state !== 'own';
    const under = !inherited && row.layer === 'host' ? underOf(row) : undefined;
    return <SettingRow unlisted item="secrets.list" key={`${row.layer}:${row.id}`} wide={row.kind !== 'login'} icon={<RowGlyph name="key" />}
      className={inherited ? 'secrets-row secrets-inherited' : 'secrets-row'}
      label={<><span className="secrets-name">{name}</span>{inherited && <span className="secrets-badge">{t('secrets.layer.account')}</span>}</>}
      description={subLine(item)}>
      {row.kind === 'var' && <span className="secrets-value">{row.value}</span>}
      {row.kind === 'secret' && <span className="secrets-value" role="img" aria-label={t('secrets.valueHidden')}>{MASK}</span>}
      {under && <SettingResetButton reset={{
        onReset: () => setDialog({ type: 'release', row, under }), targetScope: t('secrets.layer.account'), targetValue: accountValue(row), name,
      }} />}
      {row.kind === 'apiKey' && keyOf(row.id)?.checkable && <Button className="btn" disabled={checking.has(row.id)}
        aria-label={t('apiKeys.actions.checkAria', { name })} onClick={() => void check(row)}>{t('apiKeys.actions.check')}</Button>}
      {inherited
        ? <Button className="btn" aria-label={t('secrets.actions.editInAccountAria', { name })}
          onClick={() => band?.choose?.('account')}>{t('secrets.actions.editInAccount')}</Button>
        : <Button className="btn" aria-label={t('secrets.actions.editAria', { name })}
          onClick={() => setDialog({ type: 'edit', row })}>{t('secrets.actions.edit')}</Button>}
    </SettingRow>;
  }

  function list(kinds: readonly Kind[]) {
    const items = shown.filter(item => kinds.includes(item.row.kind));
    // 台帳を読めないときは、上に理由を出している。「まだありません」とは言わない
    if (!items.length) return canAdd && <p className="secrets-note">{t('secrets.empty')}</p>;
    return items.map(renderRow);
  }

  const addButton = (kind: Kind, name: string) => <Button className="btn secrets-head secrets-add" aria-label={name} disabled={!canAdd}
    onClick={() => setDialog({ type: 'add', kind })}><RowGlyph name="add" />{t('secrets.add.open')}</Button>;

  // ---- 確認の本文
  function deleteBody(row: Row): { message: string; effects: string[] } {
    const name = titleOf(row);
    if (row.kind === 'apiKey') {
      const uses = keyOf(row.id)?.uses ?? [];
      return {
        message: uses.length ? t('apiKeys.delete.withUses', { name }) : t('apiKeys.delete.noUses', { name }),
        effects: uses.map(use => `${useLabel(use, t)} — ${useEffectText(use, t)}`),
      };
    }
    const effects: string[] = [];
    if (row.env) effects.push(`${t('secrets.delete.envLabel', { name: row.env.name })} — ${t('secrets.delete.envEffect')}`);
    if (row.kind === 'login' && row.sites?.length) effects.push(`${t('secrets.delete.sitesLabel', { sites: row.sites.join(', ') })} — ${t('secrets.delete.sitesEffect')}`);
    return { message: t('secrets.delete.confirm', { name }), effects };
  }

  const [why, fix] = storage?.encrypted === false ? causeLines(storage.cause, t) : ['', null];
  const hostBroken = Boolean(data?.broken);
  const accountDown = layer === 'account' && Boolean(data?.account.broken);
  const canAdd = Boolean(data) && !hostBroken && !accountDown;
  const guideName = data?.guide ? { name: providerLabel(data.guide.provider), count: data.guide.keyIds.length } : undefined;
  const takenFirst = PROVIDER_CHOICES.find(provider => provider === 'custom' || !data?.keys.some(key => key.provider === provider)) ?? 'custom';

  return <div className="secrets-settings">
    {storage?.encrypted === false && <div className="secrets-storage" role="status">
      <p>{t('secrets.unencrypted.heading')}</p>
      <p>{why}</p>
      {fix && (storage.cause !== 'noElectron' || shows('secrets.desktopEncryption')) && <p>{fix}</p>}
    </div>}
    {loadError && <p className="secrets-note secrets-strong" role="alert">{loadError}</p>}
    {hostBroken && <p className="secrets-note secrets-strong" role="alert">{t('secrets.broken')}</p>}
    {data?.account.broken && <p className="secrets-note secrets-strong" role="status">{t('secrets.account.broken')}</p>}
    {data?.account.otherOwner && <p className="secrets-note" role="status">{t('secrets.account.otherOwner')}</p>}
    <SettingSection title={t('secrets.sections.values')} help={t('secrets.sections.valuesHelp')} actions={<>
      <Button className="btn secrets-head" disabled={!canAdd} onClick={() => setDialog({ type: 'import' })}>{t('secrets.import.open')}</Button>
      {addButton('secret', t('secrets.add.title'))}
    </>}>
      {list(['secret', 'var'])}
    </SettingSection>
    <SettingSection title={t('secrets.sections.apiKeys')} actions={layer === 'host' && addButton('apiKey', t('secrets.add.apiKeyAria'))}>
      {data?.deferred && <div role="group" aria-label={t('apiKeys.deferred.title')}>
        <p className="secrets-note secrets-strong">{t('apiKeys.deferred.title')}</p>
        {/* i18n-dynamic: apiKeys.deferred. */}
        <p className="secrets-note">{t(`apiKeys.deferred.${data.deferred}`)}</p>
      </div>}
      {guideName && <AskBox label={t('apiKeys.guide.title', guideName)}
        question={<>{t('apiKeys.guide.title', guideName)}<HelpTip name={t('apiKeys.guide.title', guideName)} text={t('apiKeys.guide.body', guideName)} /></>}
        cancel={t('apiKeys.guide.keep')} confirm={t('apiKeys.guide.merge')}
        onCancel={() => void keepAll()} onConfirm={() => { setKeep(data!.guide!.keyIds[0]); setDialog({ type: 'merge' }); }} />}
      {checks && <div className="secrets-result" role="group" aria-label={t('apiKeys.result.aria')}>
        <div className="secrets-result-head">
          <b>{checks.title}</b>
          {checks.done && <CloseButton onClick={() => setChecks(null)} />}
        </div>
        <p>{checks.done ? checks.summary : t('apiKeys.result.running')}</p>
        {checks.rows.length > 0 && <ul>
          {checks.rows.map((row, index) => <li key={index} className={row.state}>
            <span aria-hidden="true">{row.state === 'ok' ? '✓' : row.state === 'ng' ? <WarnMark /> : '…'}</span>
            <span>{`${useLabel(row.use, t)} — ${row.text}`}</span>
            {row.state === 'ng' && <Button className="secrets-link" onClick={() => openUse(row.use)}>
              {row.use.kind === 'endpoint' ? t('apiKeys.result.openEndpoint') : t('apiKeys.result.openSettings')}</Button>}
          </li>)}
        </ul>}
      </div>}
      {layer === 'account' ? <p className="secrets-note">{t('secrets.layer.apiKeyHostOnly')}</p> : !data?.deferred && list(['apiKey'])}
    </SettingSection>
    <SettingSection title={t('secrets.sections.logins')} help={t('secrets.sections.loginsHelp')} actions={addButton('login', t('secrets.add.loginAria'))}>
      {list(['login'])}
    </SettingSection>
    {statusNode}

    {dialog?.type === 'add' && data && <ItemDialog mode="add" initial={emptyDraft(layer, takenFirst, dialog.kind)} rows={data.rows} keys={data.keys}
      recent={recent} chooseFolder={chooseFolder} t={t} onSubmit={draft => submitItem(draft, undefined)} onClose={close} />}
    {dialog?.type === 'edit' && data && <ItemDialog mode="edit" initial={dialog.draft ?? draftOf(dialog.row)} initialError={dialog.error}
      rowId={dialog.row.id} rows={data.rows} keys={data.keys} recent={recent} chooseFolder={chooseFolder} t={t}
      onSubmit={draft => submitItem(draft, dialog.row)} onDelete={() => setDialog({ type: 'delete', row: dialog.row })} onClose={close} />}
    {dialog?.type === 'import' && data && <ImportDialog layer={layer} rows={data.rows} recent={recent} chooseFolder={chooseFolder} t={t}
      onImport={importEntries} onClose={close} />}
    {dialog?.type === 'leave' && <ConfirmDialog title={atHost(t('secrets.leave.title'))} confirmLabel={t('secrets.leave.confirm')} danger
      confirmDisabled={leaving}
      message={t('secrets.leave.message', { name: titleOf(dialog.row) })}
      onClose={() => { const { draft, row } = dialog; if (!leavingRef.current) setDialog({ type: 'edit', row, draft }); }}
      onConfirm={() => void confirmLeave(dialog.row, dialog.draft)}>
      <p className="secrets-note">{t('secrets.leave.alternative')}</p>
    </ConfirmDialog>}
    {dialog?.type === 'release' && <ConfirmDialog title={atHost(t('secrets.release.title'))} confirmLabel={t('secrets.release.confirm')}
      message={t('secrets.release.message', { name: titleOf(dialog.row) })} onClose={close}
      onConfirm={() => void release(dialog.row)} />}
    {dialog?.type === 'delete' && (() => {
      const body = deleteBody(dialog.row);
      return <ConfirmDialog title={atHost(t('secrets.delete.title'))} confirmLabel={t('apiKeys.delete.yes')} danger message={body.message}
        onClose={close} onConfirm={() => void remove(dialog.row)}>
        {body.effects.length > 0 && <ul className="secrets-effects">{body.effects.map(effect => <li key={effect}>{effect}</li>)}</ul>}
      </ConfirmDialog>;
    })()}
    {dialog?.type === 'merge' && data?.guide && <ConfirmDialog title={atHost(t('apiKeys.guide.pick'))} confirmLabel={t('apiKeys.guide.mergeGo')}
      confirmDisabled={!keep} onClose={close} onConfirm={() => void merge()}>
      <fieldset className="secrets-merge">
        {data.guide.keyIds.map(id => {
          const key = keyOf(id);
          if (!key) return null;
          return <label key={id} className="secrets-check">
            <Radio name="secrets-keep" checked={keep === id} onChange={() => setKeep(id)} />
            <span><b>{key.label || providerLabel(key.provider)}</b>
              <small>{key.uses.length ? t('apiKeys.guide.usedBy', { uses: key.uses.map(use => useLabel(use, t)).join(' · ') }) : t('apiKeys.uses.none')}</small></span>
          </label>;
        })}
      </fieldset>
      <p className="secrets-note">{t('apiKeys.guide.note')}</p>
    </ConfirmDialog>}
  </div>;
}
