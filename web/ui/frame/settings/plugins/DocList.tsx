import { useRef, useState, type ReactNode } from 'react';
import { t, fmt } from '../../../../i18n.mjs';
import { agentName, rememberAgentNames } from '../../../../agent-brands.mjs';
import { freshAgents } from '../../../../context-matrix.mjs';
import { joinLockReasons, lockReasonText } from '../../../../lock-tip.mjs';
import { Button } from '../../../components/Button';
import { Input, Radio } from '../../../components/Input';
import { scopedReset } from '../../../patterns/SettingRow';
import { DocPeek, shortPath } from './DocPeek';
import {
  AgentChip, AgentStrip, ChangedMark, LoadState, NoFolder, WholeSwitch, baseName, inheritedFrom, useBrands, useLoad,
  type PluginPlace, type PluginsSource, type SwitchNext, type SwitchState,
} from './shared';

/** 読み込み中の別の走査が終わるのを待つ回数と間隔 */
const BUSY_RETRIES = 15; // wait: 別の走査が終わるまでの再試行の回数
const BUSY_WAIT_MS = 200; // wait: 別の走査が終わるのを待つ 1 回の間隔

type Cell = { on?: boolean; locked?: boolean; native?: boolean; mode?: string; tip?: string; reason?: string };
type Duplicate = { path: string; realPath?: string };
export type DocRow = {
  key: string; name: string; cells: Record<string, Cell>;
  id?: string; kind?: string; path?: string; realPath?: string; root?: boolean; tokens?: number | null; content?: string | null;
  status?: string; conditional?: boolean; paths?: string[]; duplicates?: Duplicate[];
  anyOn?: boolean; rowMixed?: boolean; rowSwitchOn?: boolean; rowNextOn?: boolean; rowChangeableOn?: boolean;
  rowFixed?: boolean; rowLocked?: boolean; rowRestore?: string | null; changedHere?: boolean; from?: string | null;
  scope?: string; origins?: { source?: string; agent?: string }[]; rule?: { spread?: unknown[] };
};
export type DocGrid = { agents: string[]; rows: DocRow[]; labels?: Record<string, string>; prefer?: Record<string, string> };
export type DocKind = 'instruction' | 'skill';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const pathKey = (path: unknown) => String(path ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const parent = (path: string) => String(path ?? '').replace(/[\\/][^\\/]*$/, '');

async function loadGrid(source: PluginsSource, kind: DocKind, place: PluginPlace): Promise<DocGrid> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const grid = await source.request('docMatrix', { kind, ...(place.cwd ? { cwd: place.cwd } : {}), place: place.docPlace });
      rememberAgentNames(grid?.labels);
      return grid;
    } catch (e) {
      if ((e as { code?: string }).code !== 'SCAN_BUSY' || attempt >= BUSY_RETRIES) throw e;
      await sleep(BUSY_WAIT_MS);
    }
  }
}

/** 別のエージェントの設定から、まだ読んでいないエージェントへ広げるとき、行ごとに 1 回だけ確かめる */
function expandFrom(row: DocRow, cell: Cell): string | null {
  if (cell.on || cell.locked || cell.native) return null;
  if (row.scope === 'workspace' || row.key === '__workspace__') return null;
  if (row.rule?.spread?.length) return null;
  const origins = row.origins ?? [];
  if (!origins.length) return null;
  return origins.every(o => o.source === 'common') ? 'common' : (origins[0].agent ?? null);
}

/** 同じ名前の Skill の、選べる定義（中身の実体が 2 つ以上あるとき）。無ければ null */
function skillChoices(row: DocRow): Duplicate[] | null {
  if (row.kind !== 'skill' || !Array.isArray(row.duplicates) || row.duplicates.length < 2) return null;
  const real = new Map<string, Duplicate>();
  for (const entry of row.duplicates) {
    const key = pathKey(entry.realPath ?? entry.path);
    if (!real.has(key)) real.set(key, entry);
  }
  return real.size > 1 ? [...real.values()] : null;
}

/** 指示ファイルの目安のトークン数の合計（オンのものだけ）。表を読めていないときは 0 */
export const docTokenTotal = (grid: DocGrid | null | undefined) =>
  (grid?.rows ?? []).reduce((sum, row) => sum + (row.anyOn && Number.isFinite(row.tokens) ? Number(row.tokens) : 0), 0);

/**
 * 渡している指示・Skills の行。名前ごとのスイッチと、エージェントごとのアイコン。
 * 行を押すと中身（パス・frontmatter・本文）が下に開く。Skills は名前で絞り込め、同じ名前が複数あるときはどれを使うかを選べる。
 * 保存したら読み直す。押したトグルは、読み直しが終わるまで共通の待ち表示（usePendingToggle）で回り、押せない
 */
export function DocList({ source, kind, place, empty, run, onGrid, children }: {
  source: PluginsSource; kind: DocKind; place: PluginPlace; empty: string;
  run: (action: () => Promise<string | void>) => Promise<boolean>;
  onGrid?: (grid: DocGrid | null) => void;
  /** 一覧の末尾に置く追加の入口 */
  children?: ReactNode;
}) {
  useBrands(source);
  const { data, error, reload } = useLoad<DocGrid>(source, async () => {
    const grid = await loadGrid(source, kind, place);
    onGrid?.(grid);
    return grid;
  }, [kind, place.docPlace], !place.noFolder);
  const confirmed = useRef(new Set<string>());
  const [ask, setAsk] = useState<{ key: string; agent: string; from: string } | null>(null);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [repairing, setRepairing] = useState(false);
  const [repaired, setRepaired] = useState('');
  if (place.noFolder) return <NoFolder />;
  if (!data) {
    const unreadable = (error as { code?: string } | null)?.code === 'DOC_AGENTS_UNREADABLE';
    return <>
      <LoadState error={error} loading />
      {unreadable && <Button className="btn" disabled={repairing} onClick={() => {
        setRepairing(true);
        void run(async () => {
          const result = await source.request('repairDocAgents', {});
          await reload();
          if (result?.backup) setRepaired(t('context.repairedDocAgents', { file: result.backup }));
        }).finally(() => setRepairing(false));
      }}>{t('context.repairDocAgents')}</Button>}
    </>;
  }
  const args = (row: DocRow) => ({ kind, key: row.key, place: place.docPlace, ...(place.cwd ? { cwd: place.cwd } : {}) });
  // 指示ファイル・Skills の決まりにはアカウントの層が無い（アカウントの範囲も この PC の層を見せて書く）。層の一番上は この PC
  const docScopes = place.scopes.filter(scope => scope !== 'account');
  const apply = (command: string, extra: Record<string, unknown>, before: DocGrid, row: DocRow) => run(async () => {
    await source.request(command, extra);
    // 読み直しは 1 回だけ（保存の知らせで始まった読み込みがあればそれを待つ）。結果をそのまま比べに使う
    const after = await reload();
    const prev = before.rows.find(r => r.key === row.key);
    const fresh = Boolean(after) && freshAgents().some((a: string) => {
      const next = after!.rows.find(r => r.key === row.key);
      return Boolean(prev?.cells?.[a]?.on) !== Boolean(next?.cells?.[a]?.on);
    });
    return t(fresh ? 'context.savedFresh' : 'context.saved');
  });
  const toggleCell = (row: DocRow, agent: string, now = false) => {
    const cell = row.cells[agent];
    if (!cell || cell.locked) return;
    const from = expandFrom(row, cell);
    const id = `${kind}:${row.key}`;
    if (!now && from && !confirmed.current.has(id)) { setAsk({ key: row.key, agent, from }); return; }
    if (now) confirmed.current.add(id);
    setAsk(null);
    return apply('setDocAgent', { ...args(row), agent, on: !cell.on }, data, row);
  };
  const toggleRow = (row: DocRow) => {
    if (row.rowLocked) return;
    setAsk(null);
    return apply('setDocRow', { kind, key: row.key, on: Boolean(row.rowNextOn), place: place.docPlace, ...(place.cwd ? { cwd: place.cwd } : {}) }, data, row);
  };
  // フォルダーはその場所の決まりを外して上（親のフォルダー・この PC）を受け継ぐ。この PC（とアカウント）は、Pleiad で変えた分を外して既定に戻す
  const revert = (row: DocRow) => {
    const from = place.folder ? inheritedFrom(row.from) : t('pattern.settingRow.default');
    void run(async () => {
      await source.request('revertDocRows', { kind, keys: [row.key], place: place.docPlace });
      await reload();
      return t('context.scope.reverted', { from });
    });
  };
  const rowReset = (row: DocRow) => scopedReset({
    changed: Boolean(row.changedHere), scope: place.scope, scopes: docScopes, name: row.name,
    parentName: place.isFolder && row.from ? baseName(row.from) : undefined,
    onReset: () => revert(row),
  });
  /** 同じ名前の Skill のどれを使うか。この範囲の種類の設定（prefer）へ保存する */
  const choose = (row: DocRow, path: string) => void run(async () => {
    const view = await source.request('contextSettings', place.cwd ? { cwd: place.cwd } : {});
    const here = place.folder ? view?.places?.find((p: { current?: boolean }) => p.current) : null;
    const value = structuredClone((place.folder ? here?.kinds?.skill?.value : view?.defaults?.kinds?.skill?.value) ?? {});
    value.prefer = { ...(value.prefer ?? {}), [row.name]: path };
    await source.request('setContextSettings', { place: place.place, ...(place.cwd ? { cwd: place.cwd } : {}), kind: 'skill', value });
    await reload();
    return t('context.saved');
  });
  const toggleOpen = (id: string) => setOpened(prev => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const needle = query.trim().toLowerCase();
  const hit = (row: DocRow) => !needle || `${row.name}\n${row.path ?? ''}`.toLowerCase().includes(needle);
  const rows = data.rows.filter(hit);
  return <div className="cx-list" role="group" aria-label={t(kind === 'skill' ? 'settings.nav.skills' : 'settings.nav.instructions')}>
    {kind === 'skill' && data.rows.length > 0 && <label className="cx-find">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.2-4.2" /></svg>
      <Input type="search" value={query} autoComplete="off" placeholder={t('context.find.placeholder')} aria-label={t('context.find.aria')}
        onChange={e => setQuery(e.target.value)} />
    </label>}
    {rows.map(row => {
      const on = Boolean(row.anyOn);
      const state: SwitchState = row.rowMixed ? 'mixed' : row.rowSwitchOn ? 'true' : 'false';
      const next: SwitchNext = row.rowChangeableOn ? 'off' : row.rowRestore === 'was' ? 'restore' : 'on';
      const lockedReasons = data.agents
        .filter(a => row.cells[a]?.locked && row.cells[a]?.on)
        .map(a => lockReasonText(agentName(a), row.cells[a]));
      const asking = ask?.key === row.key ? ask : null;
      const path = row.path ?? '';
      const choices = skillChoices(row);
      const where = row.kind === 'skill' ? parent(parent(path)) : parent(path);
      const note = row.status === 'shadowed' ? t('context.row.shadowed')
        : row.conditional && Array.isArray(row.paths) ? t('context.row.conditional', { paths: row.paths.join(', ') }) : '';
      const wanted = data.prefer?.[row.name];
      const sub = choices
        ? t('sessionContext.skill.choice', {
          n: choices.length, place: shortPath(where),
          by: wanted && pathKey(wanted) === pathKey(path) ? t('sessionContext.mcp.byPrefer') : t('sessionContext.mcp.byFirst'),
        })
        : [row.root || !path ? '' : shortPath(where), note, place.isFolder && !row.changedHere ? inheritedFrom(row.from) : ''].filter(Boolean).join(' · ');
      const open = opened.has(row.key);
      const tokens = kind === 'instruction' && Number.isFinite(row.tokens)
        ? <span className="cx-tok">{t('sessionContext.amount.about', { n: fmt.number(row.tokens) })}</span> : null;
      return <div key={row.key}>
        <div className={`cx-row ag${on ? '' : ' off'}`} data-key={row.key}>
          <span className="cx-open">
            <span className="t">
              <span className="nl">
                <Button className="cx-tog nm" aria-expanded={open} onClick={() => toggleOpen(row.key)}>{row.name}</Button>
                {row.changedHere && <ChangedMark reset={rowReset(row)} />}
              </span>
              {sub && <span className="p">{sub}</span>}
            </span>
          </span>
          {tokens}
          <WholeSwitch state={state} next={next} name={row.name} fixed={Boolean(row.rowFixed) && !row.rowChangeableOn}
            fixedReason={joinLockReasons(lockedReasons)}
            disabledReason={row.rowLocked ? (joinLockReasons(lockedReasons) ?? t('context.lockReason.own', { agent: '' })) : null}
            saveKey={row.key} onToggle={() => toggleRow(row)} />
          <AgentStrip name={row.name}>
            {data.agents.map(a => {
              const cell = row.cells[a];
              if (!cell) return <AgentChip key={a} agent={a} cell={null} name={row.name} />;
              if (cell.locked) return <AgentChip key={a} agent={a} name={row.name}
                cell={{ locked: true, on: Boolean(cell.on), tip: cell.tip, reason: cell.reason, mode: cell.mode }} />;
              if (!on && !cell.on) return <AgentChip key={a} agent={a} cell={null} name={row.name} />;
              return <AgentChip key={a} agent={a} name={row.name} cell={{ on: Boolean(cell.on) }} saveKey={row.key} onToggle={() => toggleCell(row, a)} />;
            })}
          </AgentStrip>
        </div>
        {asking && <div className="cx-ask" role="group"
          aria-label={t('context.matrix.askAria', { name: row.name, to: agentName(asking.agent) })}>
          <span className="q">{t('context.matrix.ask', {
            from: asking.from === 'common' ? t('context.matrix.originCommon') : agentName(asking.from),
            name: row.name, to: agentName(asking.agent),
          })}</span>
          <Button className="tbtn" aria-label={t('settings.plugins.close')} title={t('settings.plugins.close')} onClick={() => setAsk(null)}>×</Button>
          <Button className="btn btn-primary" onClick={() => toggleCell(row, asking.agent, true)}>{t('context.matrix.confirm')}</Button>
        </div>}
        {choices && <div className="cx-choice" role="radiogroup" aria-label={t('mcp.choice.aria', { name: row.name })}>
          <span>{t('mcp.choice.lead')}</span>
          {choices.map(item => <label key={item.path}>
            <Radio name={`skill-choice-${row.key}`} checked={pathKey(item.path) === pathKey(path)} onChange={() => choose(row, item.path)} />
            {shortPath(parent(parent(item.path)))}<span className="cx-mono">{row.name}</span>
          </label>)}
        </div>}
        {open && path && <DocPeek kind={row.kind ?? kind} path={path} content={row.content} />}
      </div>;
    })}
    {!data.rows.length && empty && <p className="cx-empty">{empty}</p>}
    {needle && data.rows.length > 0 && !rows.length && <p className="cx-empty">{t('context.find.none')}</p>}
    {repaired && <p className="cx-status" role="status">{repaired}</p>}
    {children}
  </div>;
}
