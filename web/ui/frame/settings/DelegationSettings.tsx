import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { diffFromDefaults } from '../../../routing-patch.mjs';
import { RoutingLevels as SharedRoutingLevels, type RoutingLevelsProps } from '../../channels/RoutingLevels';
import { kindText, difficultyText } from '../../../delegation-routing-view.mjs';
import { keepFocus, keySelect, manageLink, registerForm, statusLine } from '../../../api-key-ui.mjs';
import { keyRadioGroup, keyRadioRow, plusKeyRow, plusRowVisible } from '../../../plus-key-row.mjs';
import { fmt } from '../../../i18n.mjs';
import { Button } from '../../components/Button';
import { Input, Textarea } from '../../components/Input';
import { DelayedWait } from '../../components/DelayedWait';
import { SettingRow, scopedReset, type SettingSource } from '../../patterns/SettingRow';
import { useShows } from '../../patterns/useShows';
import type { createDelegationPageOperations } from '../../data/delegation-page-settings.mjs';
import type { Translate } from '../types';
import { useSettingChanges } from '../../patterns/SettingSave';
import { useSettingScope } from '../settings-scope';

type LevelOptions = RoutingLevelsProps;
type Operations = ReturnType<typeof createDelegationPageOperations>;
type RoutingData = Awaited<ReturnType<Operations['read']>>;
type Patch = Parameters<ReturnType<Operations['createEditor']>['update']>[0];
type Level = { id: string; name?: string };
type Kind = { id: string; name?: string; desc?: string };
type MenuItem = { label: string; hint?: string; checked?: boolean; onClick: () => void } | { sep: true };

export interface DelegationSettingsSource extends Pick<LevelOptions, 'labelOf' | 'modelName'
  | 'agents' | 'agentOf' | 'reloadAgents' | 'recheckEndpoint' | 'loadEfforts' | 'workingDirectory'> {
  operations: Operations;
  /** 古い画面からの保存を断られたときの知らせ（最新の設定に読み直したあと） */
  notify: (text: string) => void;
  openPage: Parameters<typeof manageLink>[0];
  showMenu: (x: number, y: number, items: MenuItem[], title: string, options?: { onClose: () => void }) => unknown;
  modelsOf: (agent: string, account?: string, options?: { refresh?: boolean }) => Promise<unknown>;
  openAccount: (agent: string, account: string) => void;
  openConns: (agent: string) => void;
  createCandidateUsage?: unknown;
}

const difficulties = ['low', 'mid', 'high'];
const restoreFieldFocus = keepFocus as (root: HTMLElement, field?: string) => () => void;

function openMenu(event: MouseEvent<HTMLButtonElement>, source: DelegationSettingsSource, items: MenuItem[], title: string) {
  const button = event.currentTarget;
  const rect = button.getBoundingClientRect();
  source.showMenu(rect.left, rect.bottom + 4, items, title, {
    onClose: () => button.setAttribute('aria-expanded', 'false'),
  });
  button.setAttribute('aria-expanded', 'true');
}

function Spin() {
  return <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true">
    <circle className="rm-spin-track" cx="8" cy="8" r="6" />
    <path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" />
  </svg>;
}

function KeyChoices({ data, keyList, source, changed, failed, selectControl, t }: {
  data: RoutingData;
  keyList: Awaited<ReturnType<Operations['readKeys']>> | null;
  source: DelegationSettingsSource;
  changed: () => Promise<void>;
  failed: (error: unknown) => void;
  selectControl: React.RefObject<HTMLButtonElement | null>;
  t: Translate;
}) {
  const host = useRef<HTMLDivElement>(null);
  const renderedGroup = useRef<HTMLElement | null>(null);
  const [registering, setRegistering] = useState(false);
  const [focus, setFocus] = useState('');
  const registration = useRef<HTMLElement | null>(null);
  const { operations } = source;
  const info = data.key ?? {};
  useEffect(() => {
    const node = host.current!;
    const restoreFocus = restoreFieldFocus(node);
    const rows: HTMLElement[] = [];
    let selectButton: HTMLButtonElement | undefined;
    const choose = async (id: string | null) => {
      setRegistering(false);
      try { await operations.chooseKey(id); await changed(); }
      catch (error) { failed(error); }
      setFocus(id === 'plus' ? 'plus' : 'sel:openrouter');
    };
    if (plusRowVisible(info.plus)) {
      rows.push(plusKeyRow({ info: info.plus, checked: info.via === 'plus',
        onChoose: () => void choose('plus'), onLogin: () => void operations.login().catch(() => {}) }).row);
    }
    const name = t('routing.settings.service.openrouter');
    const choices = (keyList?.keys ?? []).filter((key: { provider: string }) => key.provider === 'openrouter');
    const current = choices.find((key: { id: string }) => key.id === info.keyRef);
    if (keyList?.migration?.state === 'deferred') {
      rows.push(keyRadioRow({ name, checked: info.via === 'key', disabled: true,
        sub: info.hasKey ? t('apiKeys.deferredInUse') : t('apiKeys.deferredShort'), onChoose: undefined }));
    } else {
      const select = keySelect({ keys: choices, current: current?.id ?? null,
        noneLabel: choices.length ? undefined : t('apiKeys.delegation.selectKey'),
        label: t('apiKeys.delegation.selectLabel', { service: name }), focusKey: 'sel:openrouter', provider: 'openrouter',
        choose, register: () => { setRegistering(true); setFocus('regin:openrouter'); } });
      selectButton = select.button;
      const status = info.via === 'key' && current ? statusLine(current) : null;
      status?.append(' · ', manageLink(source.openPage));
      select.element.addEventListener('click', (event: Event) => event.stopPropagation());
      rows.push(keyRadioRow({ name, checked: info.via === 'key', disabled: !keyList,
        sub: status ?? (current ? null : t('apiKeys.delegation.selectKey')), end: select.element,
        onChoose: select.open, focusKey: 'row:openrouter' }));
      if (registering && keyList) registration.current ??= registerForm({
        provider: 'openrouter', label: t('routing.settings.keyInput', { service: name }),
        storage: keyList.storage ?? data.storage, openPage: source.openPage, focusKey: 'regin:openrouter',
        onCancel: () => { setRegistering(false); setFocus('sel:openrouter'); },
        onSubmit: async (value: string) => {
          try {
            await operations.registerKey(value);
            setRegistering(false);
            await changed();
            setFocus('sel:openrouter');
          } catch (error) { failed(error); }
        },
      });
      if (registering && registration.current) rows.push(registration.current);
    }
    if (!registering || keyList?.migration?.state === 'deferred') registration.current = null;
    const group = keyRadioGroup(t('apiKeys.delegation.title'), rows);
    renderedGroup.current?.remove();
    renderedGroup.current = group;
    node.append(group);
    selectControl.current = selectButton ?? null;
    restoreFocus();
    return () => {
      if (selectButton?.getAttribute('aria-expanded') === 'true') selectButton.click();
      selectControl.current = null;
    };
  }, [data.key, data.storage, keyList, source, changed, failed, registering, selectControl, t]);
  useEffect(() => {
    if (focus && host.current) restoreFieldFocus(host.current, focus)();
    setFocus('');
  }, [focus]);
  return <>
    <div className="rm-gh">{t('apiKeys.delegation.title')}</div>
    <div ref={host} />
    <p className="mp-note">{t('apiKeys.delegation.note')}</p>
  </>;
}

function RoutingLevels({ source, data, root, save, refresh, modelsRevision, levelReset }: {
  source: DelegationSettingsSource; data: RoutingData; root: React.RefObject<HTMLDivElement | null>;
  save: (patch: Patch) => void; refresh: () => Promise<void>; modelsRevision: number;
  levelReset: LevelOptions['levelReset'];
}) {
  const [status, setStatus] = useState('');
  return <>
    <SharedRoutingLevels
      data={data}
      save={save}
      showMenu={source.showMenu as RoutingLevelsProps['showMenu']}
      labelOf={source.labelOf}
      modelsOf={source.modelsOf as RoutingLevelsProps['modelsOf']}
      modelName={source.modelName}
      agents={source.agents}
      agentOf={source.agentOf}
      reloadAgents={source.reloadAgents}
      openConns={source.openConns}
      openAccount={source.openAccount}
      recheckEndpoint={source.recheckEndpoint}
      loadEfforts={source.loadEfforts}
      announceOrder={setStatus}
      refreshUsage={refresh}
      workingDirectory={source.workingDirectory}
      portalContainer={root.current}
      modelsRevision={modelsRevision}
      allowDefault
      contextKind="delegation"
      levelReset={levelReset}
    />
    <div className="visually-hidden" role="status" aria-atomic="true">{status}</div>
  </>;
}

function CommitField({ value, commit, children }: {
  value: string;
  commit: (value: string) => void;
  children: (value: string, change: (value: string) => void, commit: () => void) => ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return children(draft ?? value, setDraft, () => {
    if (draft !== null && draft !== value) commit(draft);
    setDraft(null);
  });
}

function KindTable({ data, source, save, t }: {
  data: RoutingData; source: DelegationSettingsSource; save: (patch: Patch) => void; t: Translate;
}) {
  const [openKind, setOpenKind] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [focus, setFocus] = useState('');
  const tableArea = useRef<HTMLDivElement>(null);
  const { kinds, levels, table } = data.settings as { kinds: Kind[]; levels: Level[]; table: Record<string, string[]> };
  const name = (kind: Kind) => kind.name || kindText(kind.id);
  const label = (level: Level, index: number) => level.name || t('routing.settings.levelName', { n: String(index + 1) });
  const saveKinds = (list: Kind[], assignments?: Record<string, string[]>) => save({
    kinds: diffFromDefaults(list, data.defaults.kinds),
    ...(assignments && { table: diffFromDefaults(assignments, data.defaults.table) }),
  });
  const update = (id: string, patch: Partial<Kind>) =>
    saveKinds(kinds.map(kind => kind.id === id ? { ...kind, ...patch } : kind));
  useEffect(() => {
    if (!focus) return;
    if (tableArea.current) restoreFieldFocus(tableArea.current, focus)();
    setFocus('');
  }, [focus, kinds]);
  return <div ref={tableArea}>
    <div className="table-wrap rt-table"><table>
      <thead><tr><th>{t('routing.settings.tableKind')}</th>
        {difficulties.map(difficulty => <th key={difficulty}>{difficultyText(difficulty)}</th>)}</tr></thead>
      <tbody>{kinds.map((kind, index) => {
        const open = kind.id === openKind;
        const rowClass = index % 2 ? 'ev' : undefined;
        return <Fragment key={kind.id}>
          <tr className={rowClass}><th scope="row">
            <Button className="rt-kind" data-fk={`kname:${kind.id}`} aria-expanded={open}
              aria-controls={open ? `rt-kind-ed-${kind.id}` : undefined}
              onClick={() => { setOpenKind(open ? '' : kind.id); setDeleting(false); }}>
              <span className="t">{name(kind)}</span>
            </Button>
          </th>{difficulties.map((difficulty, column) => {
            const id = table[kind.id]?.[column];
            const position = levels.findIndex(level => level.id === id);
            const tier = position < 0 ? id : label(levels[position], position);
            return <td key={difficulty}><Button className="btn rt-cell" aria-haspopup="menu" aria-expanded={false}
              aria-label={t('routing.settings.tableCell', { kind: name(kind), difficulty: difficultyText(difficulty), tier })}
              onClick={event => openMenu(event, source, levels.map((level, i) => ({
                label: label(level, i), hint: String(i + 1), checked: level.id === id, onClick: () => {
                  if (level.id === id) return;
                  const row = [...table[kind.id]];
                  row[column] = level.id;
                  save({ table: diffFromDefaults({ ...table, [kind.id]: row }, data.defaults.table) });
                },
              })), `${name(kind)} · ${difficultyText(difficulty)}`)}>
              {position < 0 ? tier : position + 1}
            </Button></td>;
          })}</tr>
          {open && <tr className={`rt-kind-ed ${rowClass ?? ''}`} id={`rt-kind-ed-${kind.id}`}><td colSpan={4}>
            <label className="mp-field"><span>{t('routing.settings.kindName')}</span>
              <CommitField value={kind.name || name(kind)} commit={value => { if (value.trim()) update(kind.id, { name: value.trim() }); }}>
                {(value, change, commit) => <Input data-fk={`kin:${kind.id}`} value={value}
                  onChange={event => change(event.currentTarget.value)} onBlur={commit} />}
              </CommitField>
            </label>
            <label className="mp-field"><span>{t('routing.settings.kindDesc')}</span>
              <CommitField value={kind.desc || data.kindDescriptions?.[kind.id] || ''} commit={desc => update(kind.id, { desc })}>
                {(value, change, commit) => <>
                  <Textarea rows={2} maxLength={300} aria-describedby={`rt-kind-cnt-${kind.id}`}
                    value={value} onChange={event => change(event.currentTarget.value)} onBlur={commit} />
                  <small className="rt-count" id={`rt-kind-cnt-${kind.id}`}>{value.length} / 300</small>
                </>}
              </CommitField>
            </label>
            {deleting ? <div className="mp-confirm">
              <p className="q">{t('routing.settings.kindDelConfirm', { name: name(kind) })}</p>
              <span className="acts">
                <Button className="btn" data-fk="cancel-delete" onClick={() => {
                  setDeleting(false); setFocus(`kdel:${kind.id}`);
                }}>{t('routing.settings.delCancel')}</Button>
                <Button className="btn danger" onClick={() => {
                  const remaining = kinds.filter(item => item.id !== kind.id);
                  const assignments = { ...table }; delete assignments[kind.id];
                  setOpenKind(''); setDeleting(false);
                  saveKinds(remaining, assignments);
                  setFocus(`kname:${remaining[Math.min(index, remaining.length - 1)].id}`);
                }}>{t('routing.settings.delYes')}</Button>
              </span>
            </div> : <div className="rt-kind-foot">
              <Button className="btn danger" disabled={kinds.length < 2} data-fk={`kdel:${kind.id}`} onClick={() => {
                setDeleting(true); setFocus('cancel-delete');
              }}>{t('routing.settings.kindDelete')}</Button>
            </div>}
          </td></tr>}
        </Fragment>;
      })}</tbody>
    </table></div>
    <Button className="btn rt-add" disabled={kinds.length >= 30} onClick={() => {
      const id = `k_${Math.random().toString(36).slice(2, 8)}`;
      const next = { id, name: t('routing.settings.kindNew'), desc: '' };
      const assignments = [1, 2, 3].map(index => levels[Math.min(index, levels.length - 1)]?.id);
      saveKinds([...kinds, next], { ...table, [id]: assignments });
      setOpenKind(id); setDeleting(false); setFocus(`kin:${id}`);
    }}>{t('routing.settings.kindAdd')}</Button>
  </div>;
}

// i18n-dynamic: routing.settings.avoidValue
// i18n-dynamic: routing.settings.paceValue
export function DelegationSettings({ source, t }: { source: DelegationSettingsSource; t: Translate }) {
  const shows = useShows();
  const { operations } = source;
  const changes = useSettingChanges();
  const settingScope = useSettingScope();
  // フォルダーを 1 つも選んでいないとき（フォルダーの行が 1 つも無い）は読まない（読むと「フォルダーが要る」で本文が消える）
  const folderMissing = settingScope?.scope === 'folder' && !settingScope.folder;
  const editor = useMemo(() => operations.createEditor(settingScope), [operations, settingScope]);
  const snapshot = useSyncExternalStore(editor.store.subscribe, editor.store.getState);
  const data = editor.value(snapshot);
  const [keys, setKeys] = useState<Awaited<ReturnType<Operations['readKeys']>> | null>(null);
  const [modelsRevision, setModelsRevision] = useState(0);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const keyCard = useRef<HTMLElement>(null);
  const keySelectControl = useRef<HTMLButtonElement>(null);
  const levelsHeading = useRef<HTMLHeadingElement>(null);
  const judgeLabel = useId();
  const readKeysVersion = useRef(0);
  const refresh = useCallback(async (usageOnly = false, force = false) => {
    if (!usageOnly) setError('');
    try {
      await editor.read(force);
      if (usageOnly) return;
      const at = ++readKeysVersion.current;
      const current = editor.value();
      const models = new Map<string, [string, string]>();
      for (const candidate of current?.candidates ?? []) if (candidate.backend) {
        const account = candidate.account ?? '';
        models.set(JSON.stringify([candidate.backend, account]), [candidate.backend, account]);
      }
      const [list] = await Promise.all([operations.readKeys().catch(() => null),
        Promise.all([...models.values()].map(([agent, account]) => source.modelsOf(agent, account).catch(() => null)))]);
      if (at === readKeysVersion.current) {
        setKeys(list);
        setModelsRevision(value => value + 1);
      }
    } catch (cause) {
      setError(t('routing.settings.loadFailed', { error: String((cause as Error)?.message ?? cause) }));
    }
  }, [editor, operations, source, t]);
  const saveFailed = useCallback((cause: unknown) => {
    if ((cause as { settingFailed?: boolean }).settingFailed) return;
    setError(t('routing.settings.saveFailed', { error: String((cause as Error)?.message ?? cause) }));
  }, [t]);
  const save = useCallback((patch: Patch) => {
    setError('');
    void editor.update(patch).then(result => { if (result?.stale) source.notify(result.stale); }).catch(saveFailed);
  }, [editor, saveFailed, source]);
  const readUsage = useCallback(() => refresh(true), [refresh]);
  useEffect(() => {
    if (folderMissing) return;
    const unsubscribe = operations.subscribe((change?: string) => void refresh(change === 'usage' || change === 'endpoints'));
    void refresh(false, true);
    return () => { readKeysVersion.current++; unsubscribe(); };
  }, [operations, refresh, folderMissing, changes.revision]);

  const settings = data?.settings;
  const scope = settingScope?.scope ?? 'host';
  const folderScope = scope === 'folder';
  const hostScope = scope === 'host';
  // 出どころの注記。値が今の範囲の層にあれば「この範囲で設定」、上の層から来ていれば「上の範囲から」、どこにも無ければ「既定値」
  const scopeName = (name: string) => t(`pattern.scope.${name}`);
  // 項目ごとに重ねる設定なので、有効の行は「その項目をどの層が持つか」で出どころを見せる（項目の出どころが読めないときは設定全体の出どころ）
  const items = data?.scopeItems as Record<string, string> | null | undefined;
  const origin = (items?.enabled ?? data?.scopeSource) as string | undefined;
  const rowSource: SettingSource | undefined = !origin ? undefined
    : origin === 'default' ? { kind: 'default' }
      : origin === scope ? { kind: 'local', scopeName: scopeName(scope) }
        : { kind: 'inherited', scopeName: scopeName(origin) };
  // ↺ は今の範囲の層がその項目を持つときだけ（scopedReset の決まり: 下の範囲は親の値に戻す、一番上だけ既定に戻す）
  const ownsItem = (...names: string[]) => items ? names.some(name => items[name] === scope) : rowSource?.kind === 'local';
  const scopes = settingScope?.scopes ?? (['host', 'folder'] as const);
  // 戻り先: 親の範囲があれば親で効く値（フォルダーならこの PC の値）、一番上なら既定
  const parent = folderScope && data?.parentSettings ? data.parentSettings : null;
  const target = parent ?? data?.defaults;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  // 有効の行は 1 項目なので、外せば親（無ければ既定）を継ぐ
  const enableReset = settings ? scopedReset({
    changed: ownsItem('enabled'), scope, scopes,
    onReset: () => save({ enabled: null }),
  }) : undefined;
  // レベルの行は tiers・efforts の中の 1 段。層は tiers・efforts を丸ごと持つので、その段だけ戻り先の値にして、
  // 層の値が親と同じになればその項目ごと外す（親の値を継ぐ）。段を外したまま送ると、外した段が親ではなく既定で埋まる
  const levelReset = (tier: string) => {
    if (!settings || !target || !ownsItem('tiers', 'efforts')) return undefined;
    const targetList = target.tiers?.[tier];
    if (!targetList) return undefined;
    const changed = !same(settings.tiers?.[tier], targetList) || !same(settings.efforts?.[tier], target.efforts?.[tier]);
    return scopedReset({
      changed, scope, scopes,
      onReset: () => {
        const tiers = { ...settings.tiers, [tier]: targetList };
        const efforts = { ...settings.efforts };
        if (target.efforts?.[tier] === undefined) delete efforts[tier]; else efforts[tier] = target.efforts[tier];
        if (!parent) {
          save({ tiers: diffFromDefaults(tiers, data.defaults.tiers), efforts: diffFromDefaults(efforts, data.defaults.efforts) });
          return;
        }
        save({ tiers: same(tiers, parent.tiers) ? null : tiers, efforts: same(efforts, parent.efforts) ? null : efforts });
      },
    });
  };
  const judgeOptions = settings ? [...new Set<string>([data.defaults.judge, settings.judge])]
    .filter(judge => judge && judge !== 'none') : [];
  const judgeName = (judge: string) => judge === 'none' ? t('routing.settings.judgeNone') : judge;
  const candidates = data?.candidates ?? [];
  // 判定に使うキーは、使う PC ごとの割り当て（この PC の範囲だけで選ぶ）。フォルダーの範囲では選ばせず、警告も出さない
  const lacksKey = hostScope && settings?.judge !== 'none' && !data?.key?.hasKey;
  // 使用量・インストール・アカウントをまだ読んでいない間（起動の直後）は、候補は「使えない」のではなく「未確認」。
  // 「使える候補がありません」を出さず、場所取りの骨組みで待つ
  const usageUnread = Boolean(settings?.enabled) && data?.usageRead === false;
  const lacksCandidates = !usageUnread && !candidates.some((candidate: { usable: boolean }) => candidate.usable);
  const checkedAt = candidates.map((candidate: { checkedAt?: string }) => candidate.checkedAt).filter(Boolean).sort()[0];
  const timeStyle = { hour: '2-digit', minute: '2-digit', second: '2-digit' };
  if (folderMissing) return <div ref={root}><p className="rm-state" role="status">{t('routing.settings.folderPick')}</p></div>;
  return <div ref={root} aria-busy={!settings && !error}>
    <SettingRow item="delegationRouting" saveKey="delegationRouting.enabled" className="nf-row" label={t('routing.settings.enable')} source={rowSource} reset={enableReset}
      toggle={settings ? { checked: settings.enabled, onChange: next => save({ enabled: next }), name: t('routing.settings.enable') } : undefined}
      status={!settings && !error ? <DelayedWait as="span" label={t('routing.settings.loading')}><span className="rm-skel" /></DelayedWait> : undefined} />
    {error && <p className="rm-state rm-strong" role="status">{error}{!settings && <> <Button className="btn btn-quiet rt-load-retry"
      onClick={() => void refresh()}>{t('routing.settings.retry')}</Button></>}</p>}
    {settings && <>
      {settings.enabled && (lacksKey || lacksCandidates) && <div className="rt-eff" role="status">
        {lacksKey && <p>⚠ {t('routing.settings.effective.noKey')}
          <Button className="btn link" onClick={() => {
            keyCard.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
            const select = keySelectControl.current;
            select?.focus({ preventScroll: true }); select?.click();
          }}>{t('apiKeys.delegation.selectKey')}</Button></p>}
        {lacksCandidates && <p>⚠ {t('routing.settings.effective.noCandidates')}
          <Button className="btn link" onClick={() => {
            const heading = levelsHeading.current;
            if (!heading) return;
            heading.scrollIntoView({ block: 'start', behavior: 'smooth' });
            heading.focus({ preventScroll: true });
          }}>{t('routing.settings.effective.viewCandidates')}</Button></p>}
      </div>}
      {!folderScope && <section className="mp-panel rt-judges">
        <h3>{t('routing.settings.judgeTitle')}</h3>
        <div className="rt-judge-row"><span id={judgeLabel}>{t('routing.settings.judgeModel')}</span>
          <Button className="ef-btn" aria-haspopup="menu" aria-expanded={false} aria-describedby={judgeLabel}
            onClick={event => openMenu(event, source, [...judgeOptions.map(judge => ({
              label: judgeName(judge), checked: settings.judge === judge, onClick: () => {
                if (settings.judge !== judge) save({ judge: judge === data.defaults.judge ? null : judge });
              },
            })), { sep: true }, { label: judgeName('none'), checked: settings.judge === 'none',
              onClick: () => { if (settings.judge !== 'none') save({ judge: 'none' }); },
            }], t('routing.settings.judgeModel'))}>{judgeName(settings.judge)}</Button>
        </div>
      </section>}
      {hostScope && <section className="mp-panel rt-keys" ref={keyCard}>
        <KeyChoices data={data} keyList={keys} source={source} changed={refresh} failed={saveFailed} selectControl={keySelectControl} t={t} />
      </section>}
      <div className="rt-advanced">
        <div>
          <div className="rt-sub-head"><h3 ref={levelsHeading} tabIndex={-1}>{t('routing.settings.levelsTitle')}</h3></div>
          <div className="rt-usage-at">{usageUnread
            ? <DelayedWait as="span" label={t('routing.settings.loading')}><span className="rm-skel" /></DelayedWait>
            : checkedAt ? <small>{t('routing.settings.usageAt', {
              time: fmt.time(checkedAt, timeStyle),
            })}</small> : null}
            <Button className="btn rt-refresh" aria-label={t('routing.settings.refresh')} aria-busy={refreshing || undefined}
              disabled={refreshing || !settings.enabled} onClick={async () => {
                setRefreshing(true);
                try { await changes.refresh?.(); await refresh(false, true); } catch { /* 行の中で再試行 */ } finally { setRefreshing(false); }
              }}>{refreshing ? <Spin /> : t('routing.settings.refresh')}</Button>
          </div>
          <RoutingLevels source={source} data={data} root={root} save={save} refresh={readUsage} modelsRevision={modelsRevision} levelReset={levelReset} />
          <h3 className="rt-sub-title">{t('routing.settings.tableTitle')}</h3>
          <KindTable data={data} source={source} save={save} t={t} />
          {shows('delegation.usagePolicy') && <>
          <h3 className="rt-sub-title">{t('routing.settings.policyTitle')}</h3>
          <div className="rt-policy">
            {([
              ['avoidPercent', t('routing.settings.avoid'), t('routing.settings.avoidUnit'), 1, 100, 1, 'avoidValue'],
              ['paceLimit', t('routing.settings.pace'), t('routing.settings.paceUnit'), 0.1, 10, 0.1, 'paceValue'],
            ] as const).map(([key, label, unit, min, max, step, valueKey]) => {
              const value = settings[key];
              const defaultValue = data.defaults[key];
              const changed = value !== defaultValue;
              const resetLabel = t('pattern.settingRow.resetToDefaultWithValue', { value: t(`routing.settings.${valueKey}`, { value: String(defaultValue) }) });
              return <label className="mp-field rt-number" key={key}>
                <span>{label}</span>
                <span className="rt-number-row">
                  <CommitField value={String(value)} commit={next => {
                    const number = Number(next);
                    if (hostScope && Number.isFinite(number)) save({ [key]: number === defaultValue ? null : number });
                  }}>{(current, change, commit) => <Input type="number" min={min} max={max} step={step} value={current}
                    disabled={!hostScope}
                    onChange={event => change(event.currentTarget.value)} onBlur={commit} onKeyDown={event => {
                      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
                    }} />}</CommitField>
                  <span className="rt-unit">{unit}</span>
                  {changed && <Button className="btn btn-icon rt-reset-field" aria-label={resetLabel} title={resetLabel}
                    disabled={!hostScope} onClick={() => save({ [key]: null })}>
                    <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7" /><path d="M4 4v4.5h4.5" /></svg>
                  </Button>}
                </span>
              </label>;
            })}
          </div>
          </>}
        </div>
      </div>
    </>}
  </div>;
}
