import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { diffFromDefaults } from '../../../routing-patch.mjs';
import { RoutingLevels as SharedRoutingLevels, type RoutingLevelsProps } from '../../channels/RoutingLevels';
import { kindText, difficultyText, splitCandidate } from '../../../delegation-routing-view.mjs';
import { keepFocus } from '../../../api-key-ui.mjs';
import { fmt } from '../../../i18n.mjs';
import { chevRightIcon, plusIcon } from '../../../icons.mjs';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/Glyph';
import { Input, Textarea } from '../../components/Input';
import { DelayedWait } from '../../components/DelayedWait';
import { AiChoiceRow } from '../../patterns/AiChoiceRow';
import { SettingRow, scopedReset } from '../../patterns/SettingRow';
import { useSettingChanges } from '../../patterns/SettingSave';
import { SettingSection } from '../../patterns/SettingSection';
import type { createDelegationPageOperations } from '../../data/delegation-page-settings.mjs';
import type { Translate } from '../types';
import { useSettingScope } from '../settings-scope';
import { SettingsPageLead } from '../settings-page-slots';
import './delegation-settings.css';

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
  openPage: (page: string) => void;
  showMenu: (x: number, y: number, items: MenuItem[], title: string, options?: { onClose: () => void }) => unknown;
  modelsOf: (agent: string, account?: string, options?: { refresh?: boolean }) => Promise<unknown>;
  openAccount: (agent: string, account: string) => void;
  openConns: (agent: string) => void;
  createCandidateUsage?: unknown;
}

/** 委譲のページのタブ */
type DelegationTab = 'candidates' | 'kinds' | 'detail';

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
  const { operations } = source;
  const info = data.key ?? {};
  const deferred = keyList?.migration?.state === 'deferred';
  const change = async (run: () => Promise<unknown>) => {
    try { await run(); await changed(); return true; }
    catch (error) { failed(error); return false; }
  };
  return <AiChoiceRow item="delegationRouting" label={t('apiKeys.choice.label')} what={t('apiKeys.choice.what.delegation')}
    value={info.via === 'plus' ? 'plus' : info.via === 'key' ? info.keyRef ?? null : null}
    keys={keyList && (keyList.keys ?? []).filter((key: { provider: string }) => key.provider === 'openrouter')}
    plus={info.plus} storage={keyList?.storage ?? data.storage}
    deferred={deferred ? { inUse: info.via === 'key' && Boolean(info.hasKey) } : null}
    none={{ note: t('routing.settings.effective.noAi') }}
    onChoose={id => change(() => operations.chooseKey(id))} onRegister={key => change(() => operations.registerKey(key))}
    onLogin={() => void operations.login().catch(() => {})} openKeys={() => source.openPage('secrets')} buttonRef={selectControl} />;
}

function RoutingLevels({ source, data, root, save, refresh, modelsRevision, levelReset }: {
  source: DelegationSettingsSource; data: RoutingData; root: React.RefObject<HTMLDivElement | null>;
  save: (patch: Patch) => void; refresh: () => Promise<void>; modelsRevision: number;
  levelReset: LevelOptions['levelReset'];
}) {
  const [status, setStatus] = useState('');
  const { stopped } = useSettingChanges();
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
      stacked
      asleep={stopped}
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
  return <div ref={tableArea} data-setting-label={t('routing.settings.tableTitle')}>
    <table className="rt-kinds">
      <thead><tr><th scope="col">{t('routing.settings.tableKind')}</th>
        {difficulties.map((difficulty, column) => <th scope="col" key={difficulty}>{column
          ? difficultyText(difficulty) : t('routing.settings.tableDifficulty', { difficulty: difficultyText(difficulty) })}</th>)}</tr></thead>
      <tbody>{kinds.map((kind, index) => {
        const open = kind.id === openKind;
        return <Fragment key={kind.id}>
          <tr><th scope="row">
            <Button className="rt-kind" data-fk={`kname:${kind.id}`} aria-expanded={open}
              aria-controls={open ? `rt-kind-ed-${kind.id}` : undefined}
              onClick={() => { setOpenKind(open ? '' : kind.id); setDeleting(false); }}>
              <Glyph markup={chevRightIcon} /><span className="t">{name(kind)}</span>
            </Button>
          </th>{difficulties.map((difficulty, column) => {
            const id = table[kind.id]?.[column];
            const position = levels.findIndex(level => level.id === id);
            const tier = position < 0 ? id : label(levels[position], position);
            return <td key={difficulty}><Button className="ak-selbtn rt-cell" aria-haspopup="menu" aria-expanded={false}
              aria-label={t('routing.settings.tableCell', { kind: name(kind), difficulty: difficultyText(difficulty), tier })}
              onClick={event => openMenu(event, source, levels.map((level, i) => ({
                label: label(level, i), hint: String(i + 1), checked: level.id === id, onClick: () => {
                  if (level.id === id) return;
                  const row = [...table[kind.id]];
                  row[column] = level.id;
                  save({ table: diffFromDefaults({ ...table, [kind.id]: row }, data.defaults.table) });
                },
              })), `${name(kind)} · ${difficultyText(difficulty)}`)}>
              <span className="ak-seltxt rt-cell-name">{tier}</span><span className="ak-seltxt rt-cell-no">{position < 0 ? tier : position + 1}</span><span className="ak-chev" aria-hidden="true" />
            </Button></td>;
          })}</tr>
          {open && <tr className="rt-kind-ed" id={`rt-kind-ed-${kind.id}`}><td colSpan={4}><div className="rt-kind-card">
            <label><span>{t('routing.settings.kindName')}</span>
              <CommitField value={kind.name || name(kind)} commit={value => { if (value.trim()) update(kind.id, { name: value.trim() }); }}>
                {(value, change, commit) => <Input data-fk={`kin:${kind.id}`} value={value}
                  onChange={event => change(event.currentTarget.value)} onBlur={commit} />}
              </CommitField>
            </label>
            <label><span>{t('routing.settings.kindDesc')}</span>
              <CommitField value={kind.desc || data.kindDescriptions?.[kind.id] || ''} commit={desc => update(kind.id, { desc })}>
                {(value, change, commit) => <>
                  <Textarea rows={2} maxLength={300} aria-describedby={`rt-kind-cnt-${kind.id}`}
                    value={value} onChange={event => change(event.currentTarget.value)} onBlur={commit} />
                  <small className="rt-count" id={`rt-kind-cnt-${kind.id}`}>{value.length} / 300</small>
                </>}
              </CommitField>
            </label>
            {deleting ? <div className="rt-kind-foot rt-kind-ask">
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
          </div></td></tr>}
        </Fragment>;
      })}</tbody>
    </table>
    <Button className="btn rt-kind-add" disabled={kinds.length >= 30} onClick={() => {
      const id = `k_${Math.random().toString(36).slice(2, 8)}`;
      const next = { id, name: t('routing.settings.kindNew'), desc: '' };
      const assignments = [1, 2, 3].map(index => levels[Math.min(index, levels.length - 1)]?.id);
      saveKinds([...kinds, next], { ...table, [id]: assignments });
      setOpenKind(id); setDeleting(false); setFocus(`kin:${id}`);
    }}><Glyph markup={plusIcon} />{t('routing.settings.kindAdd')}</Button>
  </div>;
}

/** 使用量の方針の数値。焦点が外れたとき・Enter で保存し、既定と同じ値なら既定に戻す（null） */
function PolicyNumber({ name, value, defaultValue, unit, min, max, step, locked, save }: {
  name: string; value: number; defaultValue: number; unit: string; min: number; max: number; step: number; locked: boolean;
  save: (value: number | null) => void;
}) {
  return <CommitField value={String(value)} commit={next => {
    const number = Number(next);
    if (!locked && next.trim() && Number.isFinite(number)) save(number === defaultValue ? null : number);
  }}>{(current, change, commit) => <span className="rt-number">
    <Input type="number" min={min} max={max} step={step} value={current} disabled={locked} aria-label={`${name} (${unit})`}
      onChange={event => change(event.currentTarget.value)} onBlur={commit} onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
      }} />{unit}</span>}</CommitField>;
}

/** 名前を読む相手: 候補のエージェントとアカウントの組（重ねない）。中身が同じなら同じ文字になる */
const namesOf = (candidates?: { backend?: string | null; account?: string | null }[]) =>
  JSON.stringify([...new Map((candidates ?? []).filter(one => one.backend).map(one => [`${one.backend}
${one.account ?? ''}`, [one.backend, one.account ?? '']])).values()]);

/**
 * 設定 › 委譲。上の「委譲先を自動で選ぶ」と警告は、3 つのタブ（候補・作業の種類・詳細）で共有する。
 * tab … 開いているタブの本文だけを出す。省くと 3 つを続けて出す。openTab … 警告から、直す場所のあるタブを開く
 */
export function DelegationSettings({ source, t, tab, openTab }: {
  source: DelegationSettingsSource; t: Translate; tab?: string; openTab?: (tab: string) => void;
}) {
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
  const keySelectControl = useRef<HTMLButtonElement>(null);
  const candidatesArea = useRef<HTMLDivElement>(null);
  /** 警告のボタンで別のタブへ移った後に、焦点を置く先 */
  const revealAfterMove = useRef<DelegationTab | null>(null);
  const readKeysVersion = useRef(0);
  /** 候補のモデルの名前を、読めたエージェントから順に出す（1 つが遅くても、ほかの名前を待たせない） */
  const readNames = useCallback((candidates: string) => {
    for (const [agent, account] of JSON.parse(candidates) as [string, string][]) {
      void source.modelsOf(agent, account).then(() => setModelsRevision(value => value + 1), () => {});
    }
  }, [source]);
  const refresh = useCallback(async (usageOnly = false, force = false) => {
    if (!usageOnly) setError('');
    try {
      await editor.read(force);
      if (usageOnly) return;
      const at = ++readKeysVersion.current;
      readNames(namesOf(editor.value()?.candidates));
      const list = await operations.readKeys().catch(() => null);
      if (at === readKeysVersion.current) setKeys(list);
    } catch (cause) {
      setError(t('routing.settings.loadFailed', { error: String((cause as Error)?.message ?? cause) }));
    }
  }, [editor, operations, readNames, t]);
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

  // 使用量の取り直しは時間がかかるので、候補が届いたらモデルの名前を先に読み始める
  const names = namesOf(data?.candidates);
  useEffect(() => readNames(names), [names, readNames]);

  const settings = data?.settings;
  /** 警告から、直す場所（使う AI の選択・候補の一覧）へ移る。別のタブにあれば、先にそのタブを開く */
  const reveal = (where: DelegationTab) => {
    if (tab && tab !== where) { revealAfterMove.current = where; openTab?.(where); return; }
    revealAfterMove.current = null;
    // どちらも本文の先頭近くにある。その場所だけを送ると、上に残る見出しとタブの下に隠れるので、本文ごと先頭へ戻す
    root.current?.closest('.settings-content')?.scrollTo?.({ top: 0 });
    if (where === 'detail') { keySelectControl.current?.focus(); keySelectControl.current?.click(); }
    else candidatesArea.current?.focus({ preventScroll: true });
  };
  useEffect(() => { if (tab && revealAfterMove.current === tab) reveal(revealAfterMove.current); }, [tab]);
  const scope = settingScope?.scope ?? 'host';
  const folderScope = scope === 'folder';
  const hostScope = scope === 'host';
  // 項目ごとに重ねる設定なので、「その項目をどの層が持つか」で見る（項目の出どころが読めないときは設定全体の出どころ）
  const items = data?.scopeItems as Record<string, string> | null | undefined;
  // ↺ は今の範囲の層がその項目を持つときだけ（scopedReset の決まり: 下の範囲は親の値に戻す、一番上だけ既定に戻す）
  const ownsItem = (...names: string[]) => items ? names.some(name => items[name] === scope) : data?.scopeSource === scope;
  const scopes = settingScope?.scopes ?? (['host', 'folder'] as const);
  // 戻り先: 親の範囲があれば親で効く値（フォルダーならこの PC の値）、一番上なら既定
  const parent = folderScope && data?.parentSettings ? data.parentSettings : null;
  const target = parent ?? data?.defaults;
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  // 有効の行は 1 項目なので、外せば親（無ければ既定）を継ぐ
  const enableReset = settings ? scopedReset({ parentName: settingScope?.hostName,
    changed: ownsItem('enabled'), scope, scopes, targetValue: target ? target.enabled ? t('pattern.settingRow.on') : t('pattern.settingRow.off') : undefined,
    onReset: () => save({ enabled: null }),
  }) : undefined;
  // レベルの行は tiers・efforts の中の 1 段。層は tiers・efforts を丸ごと持つので、その段だけ戻り先の値にして、
  // 層の値が親と同じになればその項目ごと外す（親の値を継ぐ）。段を外したまま送ると、外した段が親ではなく既定で埋まる
  const candidateLabel = (candidate: string) => {
    const { backend, model, account, endpoint } = splitCandidate(candidate);
    return (model && !endpoint && source.modelName(backend, model, account ?? '')) || model || source.labelOf(backend);
  };
  const levelReset = (tier: string) => {
    if (!settings || !target || !ownsItem('tiers', 'efforts')) return undefined;
    const targetList = target.tiers?.[tier];
    if (!targetList) return undefined;
    const listChanged = !same(settings.tiers?.[tier], targetList), effortChanged = !same(settings.efforts?.[tier], target.efforts?.[tier]);
    const levels = settings.levels as Level[], at = levels.findIndex(level => level.id === tier);
    const depth = target.efforts?.[tier]?.['*'];
    return scopedReset({ parentName: settingScope?.hostName,
      changed: listChanged || effortChanged, scope, scopes, name: levels[at]?.name || t('routing.settings.levelName', { n: String(at + 1) }),
      // 戻り先の値: 変わる方（候補の並び・推論の深さ）を書く
      targetValue: [
        listChanged && ((targetList as string[]).map(candidateLabel).join(t('routing.settings.nameJoin')) || t('routing.settings.empty')),
        effortChanged && t('routing.effort.depthValue', { value: depth || t('routing.effort.conversation') }),
      ].filter(Boolean).join(t('routing.line.join')),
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
  // 表示だけ提供元（perplexity/ など）を省く。省くと選択肢で同じ名前になるときは省かない。保存・送信は元の識別子のまま
  const judgeBase = (judge: string) => judge.includes('/') ? judge.slice(judge.indexOf('/') + 1) : judge;
  const judgeDisplay = (judge: string) => {
    const base = judgeBase(judge);
    return judgeOptions.some(other => other !== judge && judgeBase(other) === base) ? judge : base;
  };
  const judgeName = (judge: string) => judge === 'none' ? t('routing.settings.judgeNone') : judgeDisplay(judge);
  const candidates = data?.candidates ?? [];
  // 判定に使うキーは、使う PC ごとの割り当て（この PC の範囲だけで選ぶ）。フォルダーの範囲では選ばせず、警告も出さない
  const lacksKey = hostScope && settings?.judge !== 'none' && !data?.key?.hasKey;
  // 使用量・インストール・アカウントをまだ読んでいない間（起動の直後）は、候補は「使えない」のではなく「未確認」。
  // 「使える候補がありません」を出さず、場所取りの骨組みで待つ
  const usageUnread = Boolean(settings?.enabled) && data?.usageRead === false;
  const lacksCandidates = !usageUnread && !candidates.some((candidate: { usable: boolean }) => candidate.usable);
  const checkedAt = candidates.map((candidate: { checkedAt?: string }) => candidate.checkedAt).filter(Boolean).sort()[0];
  // 使用量の方針は使う PC ごとの値なので、この PC の範囲だけで変えて戻せる
  const policyReset = (key: 'avoidPercent' | 'paceLimit', name: string, targetValue: string) => settings && data
    ? scopedReset({ parentName: settingScope?.hostName, changed: hostScope && settings[key] !== data.defaults[key], scope, scopes, name, targetValue, onReset: () => save({ [key]: null }) })
    : undefined;
  const show = (name: DelegationTab) => !tab || tab === name;
  if (folderMissing) return <div ref={root}><p className="rm-state" role="status">{t('routing.settings.folderPick')}</p></div>;
  return <div ref={root} className="rt-page" aria-busy={!settings && !error}>
    <SettingsPageLead>
      <SettingRow item="delegationRouting" saveKey="delegationRouting.enabled" label={t('routing.settings.enable')} help={t('routing.settings.enableHelp')} reset={enableReset}
        toggle={settings ? { checked: settings.enabled, onChange: next => save({ enabled: next }), name: t('routing.settings.enable') } : undefined}
        status={!settings && !error ? <DelayedWait as="span" label={t('routing.settings.loading')}><span className="rm-skel" /></DelayedWait> : undefined} />
      {error && <p className="rm-state rm-strong" role="status">{error}{!settings && <> <Button className="btn btn-quiet rt-load-retry"
        onClick={() => void refresh()}>{t('routing.settings.retry')}</Button></>}</p>}
      {settings?.enabled && (lacksKey || lacksCandidates) && <div className="rt-eff" role="status">
        {lacksKey && <p><span>{t('routing.settings.effective.noKey')}</span>
          <Button className="btn" onClick={() => reveal('detail')}>{t('apiKeys.delegation.selectKey')}</Button></p>}
        {lacksCandidates && <p><span>{t('routing.settings.effective.noCandidates')}</span>
          <Button className="btn" onClick={() => reveal('candidates')}>{t('routing.settings.effective.viewCandidates')}</Button></p>}
      </div>}
    </SettingsPageLead>
    {settings && <>
      {show('candidates') && <div className="rt-candidates" ref={candidatesArea} tabIndex={-1} data-setting-label={t('routing.settings.levelsTitle')}>
        <div className="rt-usage-at">{usageUnread
          ? changes.stopped ? <span>{t('stopped.background')}</span> : <DelayedWait as="span" label={t('routing.settings.loading')}><span className="rm-skel" /></DelayedWait>
          : checkedAt ? <span>{t('routing.settings.usageAt', { time: fmt.time(checkedAt, { hour: 'numeric', minute: '2-digit' }) })}</span> : null}
          <Button className="btn rt-refresh" aria-label={t('routing.settings.refresh')} aria-busy={refreshing || undefined}
            disabled={refreshing || !settings.enabled} onClick={async () => {
              setRefreshing(true);
              try { await changes.refresh?.(); await refresh(false, true); } catch { /* 起こせなかった理由は、行の「もう一度」と一緒に出ている */ } finally { setRefreshing(false); }
            }}>{refreshing ? <Spin /> : t('routing.settings.refresh')}</Button>
        </div>
        <RoutingLevels source={source} data={data} root={root} save={save} refresh={readUsage} modelsRevision={modelsRevision} levelReset={levelReset} />
      </div>}
      {show('kinds') && <div className="rt-kinds-area"><KindTable data={data} source={source} save={save} t={t} /></div>}
      {show('detail') && <>
        {!folderScope && <SettingSection item="delegationRouting" title={t('routing.settings.judgeTitle')}>
          <SettingRow item="delegationRouting" label={t('routing.settings.judgeModel')} help={t('routing.settings.judgeHelp')} wide
            reset={scopedReset({ parentName: settingScope?.hostName, changed: settings.judge !== data.defaults.judge, scope, scopes, name: t('routing.settings.judgeModel'),
              targetValue: judgeName(data.defaults.judge), onReset: () => save({ judge: null }) })}>
            <Button className="ak-selbtn ai-choice-btn rt-judge" aria-haspopup="menu" aria-expanded={false}
              aria-label={`${t('routing.settings.judgeModel')}: ${judgeName(settings.judge)}`}
              onClick={event => openMenu(event, source, [...judgeOptions.map(judge => ({
                label: judgeName(judge), checked: settings.judge === judge, onClick: () => {
                  if (settings.judge !== judge) save({ judge: judge === data.defaults.judge ? null : judge });
                },
              })), { sep: true }, { label: judgeName('none'), checked: settings.judge === 'none',
                onClick: () => { if (settings.judge !== 'none') save({ judge: 'none' }); },
              }], t('routing.settings.judgeModel'))}><span className="ak-seltxt">{judgeName(settings.judge)}</span><span className="ak-chev" aria-hidden="true" /></Button>
          </SettingRow>
          {hostScope && <KeyChoices data={data} keyList={keys} source={source} changed={refresh} failed={saveFailed} selectControl={keySelectControl} t={t} />}
        </SettingSection>}
        <SettingSection item="delegation.usagePolicy" title={t('routing.settings.policyTitle')}>
          {!hostScope && <p className="rt-lead">{t('routing.settings.policyHost')}</p>}
          <SettingRow item="delegation.usagePolicy" label={t('routing.settings.avoid')} help={t('routing.settings.avoidHelp')} locked={!hostScope}
            reset={policyReset('avoidPercent', t('routing.settings.avoid'), t('routing.settings.avoidValue', { value: String(data.defaults.avoidPercent) }))}>
            <PolicyNumber name={t('routing.settings.avoid')} unit={t('routing.settings.avoidUnit')} value={settings.avoidPercent}
              defaultValue={data.defaults.avoidPercent} min={1} max={100} step={1} locked={!hostScope} save={value => save({ avoidPercent: value })} />
          </SettingRow>
          <SettingRow item="delegation.usagePolicy" label={t('routing.settings.pace')} help={t('routing.settings.paceHelp')} locked={!hostScope}
            reset={policyReset('paceLimit', t('routing.settings.pace'), t('routing.settings.paceValue', { value: String(data.defaults.paceLimit) }))}>
            <PolicyNumber name={t('routing.settings.pace')} unit={t('routing.settings.paceUnit')} value={settings.paceLimit}
              defaultValue={data.defaults.paceLimit} min={0.1} max={10} step={0.1} locked={!hostScope} save={value => save({ paceLimit: value })} />
          </SettingRow>
        </SettingSection>
      </>}
    </>}
  </div>;
}
