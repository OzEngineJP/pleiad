import { useHostView } from '../../SettingsHost';
import { remoteBridge } from '../../../../shell-bridge.mjs';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { t, fmt } from '../../../../i18n.mjs';
import { agentName, rememberAgentNames } from '../../../../agent-brands.mjs';
import { joinLockReasons, lockReasonText } from '../../../../lock-tip.mjs';
import {
  AddButton, AgentChip, AgentMark, AgentOwn, AgentStrip, AskBox, ChangedMark, CloseButton, CONFIRM_MS, Fold, LoadState, NoFolder, PluginRow, WholeSwitch,
  baseName, inheritedFrom, parentNote, useBrands, useLoad, usePluginPlace, useStatus, type PluginsSource, type SwitchNext, type SwitchState,
} from './shared';
import { Button } from '../../../components/Button';
import { SettingRow, scopedReset } from '../../../patterns/SettingRow';
import { useSettingChanges } from '../../../patterns/SettingSave';
import { SettingSection } from '../../../patterns/SettingSection';
import { Input } from '../../../components/Input';
import { ChoiceButton } from './controls';
import { ConnectorAccounts, type ConnectorAccount } from './ConnectorAccounts';
import { useShows } from '../../../patterns/useShows';
import { MASK, McpFormError, buildValue, draftFrom, newDraft, type McpAuth, type McpDraft, type Pair } from './mcpValue';

type Cell = { mode: 'toggle' | 'locked' | 'blocked' | 'none'; state: 'on' | 'off'; tip?: string; reason?: string };
type Row = {
  key: string; name: string; kind: string; group: 'agent' | 'ply'; transport: string; cells: Record<string, Cell>;
  on?: boolean; rowSwitchOn?: boolean; rowMixed?: boolean; rowFixed?: boolean; rowChangeableOn?: boolean;
  rowRestore?: string | null; rowLocked?: boolean; registered?: boolean;
  origins?: string[]; plugin?: string | null; needsAuth?: boolean;
};
type Matrix = {
  agents: string[]; rows: Row[]; labels?: Record<string, string>;
  connectors?: 'reading' | 'ready' | 'none'; connectorAccounts?: ConnectorAccount[];
};
type Registration = {
  name: string; transport: string; url?: string; auth?: string; headerNames?: string[]; envKeys?: string[];
  authStatus?: { state?: string; expiresAt?: number; needsScope?: boolean; message?: string }; pending?: unknown[];
};
type Registry = { servers: Registration[]; storage?: { encrypted?: boolean }; revision?: unknown; settings?: { clientMetadataUrl?: string | null } };
type PlaceView = { path?: string; current?: boolean; kinds?: { mcp?: { rows?: Record<string, string | null> } } };
type View = { places?: PlaceView[] };
type Loaded = { matrix: Matrix | null; registry: Registry | null; registryError: Error | null; view: View | null };
type Note = { text: string; url?: string };

const pathKey = (p: string | null | undefined) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const remoteWindow = () => Boolean(remoteBridge(globalThis.window));
/** 直すまで使えないログインの状態。行の下の文を強く出す */
const LOGIN_TROUBLE = ['signed-out', 'expired', 'locked', 'error'];
/** 行に直接「ログイン」を出す状態（ほかの状態のログインは、開いた中にある） */
const LOGIN_NEEDED = ['signed-out', 'expired'];

function stateText(state: string | undefined): string {
  switch (state) {
    case 'signed-in': return t('mcp.state.signedIn');
    case 'signed-out': return t('mcp.state.signedOut');
    case 'expired': return t('mcp.state.expired');
    case 'pending': return t('mcp.state.pending');
    case 'locked': return t('mcp.state.locked');
    default: return t('mcp.state.error');
  }
}

const transportName = (transport: string) => (transport === 'stdio' ? t('mcp.transport.stdio') : t('mcp.transport.url'));

const ICON = {
  connector: 'M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.6 4.5 4.5 0 0 0 7 18.5z',
  plugin: 'M9 3v4m6-4v4M6 7h12v3.5a6 6 0 0 1-12 0zM12 16.5V21',
};

/** 行の左の印。設定ファイルの MCP は つなぎ方（コマンド・URL）、プラグインとコネクターはそれぞれの印 */
function KindIcon({ row }: { row: Row }) {
  if (row.kind === 'plugin' || row.kind === 'connector') {
    return <span className="cx-ic" data-kind={row.kind} title={row.kind === 'plugin' ? t('mcp.matrix.kindPlugin') : t('mcp.matrix.connector')}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON[row.kind]} /></svg>
    </span>;
  }
  const stdio = row.transport === 'stdio';
  return <span className="cx-ic" data-kind={stdio ? 'stdio' : 'url'} title={transportName(row.transport)}>
    {stdio
      ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 8 4 4-4 4M12 16h7" /></svg>
      : <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M4 12h16M12 4c3 3 3 13 0 16M12 4c-3 3-3 13 0 16" /></svg>}
  </span>;
}

/** 呼び名（読み上げ・確認に使う）。プラグインは「プラグイン名の MCP 名」、コネクターは「コネクター名」 */
const calledOf = (row: Row) => (row.kind === 'plugin' ? t('mcp.matrix.pluginCalled', { plugin: row.plugin, name: row.name })
  : row.kind === 'connector' ? t('mcp.matrix.connectorCalled', { name: row.name }) : row.name);

/** この名前の定義を持っているエージェントのロゴ */
function OriginMarks({ row }: { row: Row }) {
  const origins = row.origins ?? [];
  if (!origins.length) return null;
  // i18n-dynamic: mcp.matrix.origin
  const text = t(row.kind === 'plugin' ? 'mcp.matrix.originPlugin' : row.kind === 'connector' ? 'mcp.matrix.originConnector' : 'mcp.matrix.originAgent',
    { agents: origins.map(agentName).join('・') });
  return <span className="cx-src" role="img" aria-label={text} title={text}>
    {origins.map(id => <span key={id} className={`sm be-${id}`}><AgentMark agent={id} /></span>)}
  </span>;
}

/** 外部 MCP。Pleiad に登録したものだけを、エージェントごとに渡す・渡さないで切り替える */
export function McpSettings({ source }: { source: PluginsSource }) {
  const { stopped } = useSettingChanges();
  // 「ブラウザでログイン」を出すか。出さない所では、登録済みの行は残してボタンを出さず、編集と追加はトークンから
  const selected = useHostView();
  const browserLogin = useShows()('mcp.browserLogin');
  const place = usePluginPlace();
  useBrands(source);
  const status = useStatus();
  const { data, error, reload } = useLoad<Loaded>(source, async () => {
    let registryError: Error | null = null;
    const [matrix, registry, view] = await Promise.all([
      source.request('mcpMatrix', { ...(place.cwd ? { cwd: place.cwd } : {}), place: place.place, refresh: false }),
      source.request('listPlyMcp', {}).catch((e: Error) => { registryError = e; return null; }),
      place.folder ? source.request('contextSettings', { cwd: place.folder }).catch(() => null) : Promise.resolve(null),
    ]);
    rememberAgentNames(matrix?.labels);
    return { matrix, registry, registryError, view };
  }, [place.place, place.scope], !place.noFolder && place.scope !== 'account');
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [draft, setDraft] = useState<McpDraft | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ key: string; agent: string } | null>(null);
  const confirmed = useRef<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<{ name: string; to: string } | null>(null);
  const note = (name: string, value: Note | null) => setNotes(prev => {
    const next = { ...prev };
    if (value) next[name] = value; else delete next[name];
    return next;
  });
  useEffect(() => source.subscribe?.(event => {
    if (event?.type !== 'mcpAuth' || !event.name) return;
    if (event.phase === 'done') note(event.name, { text: t('mcp.loginFlow.done') });
    else if (event.phase === 'error') note(event.name, { text: event.message ? t('mcp.loginFlow.failedWith', { error: event.message }) : t('mcp.loginFlow.failed') });
  }), [source]);
  if (place.noFolder) return <NoFolder />;
  if (place.scope === 'account') return <SettingSection><p className="cx-empty">{t('settings.plugins.accountUnsupportedMcp')}</p></SettingSection>;
  if (!data?.matrix) return <LoadState error={error} loading={!error} />;

  const { matrix, registry, registryError, view } = data;
  const host = !place.isFolder;
  const rows = matrix.rows.filter(row => row.group === 'ply');
  const current = view?.places?.find(p => p.current)?.kinds?.mcp?.rows ?? {};
  const where = { place: place.place, ...(place.cwd ? { cwd: place.cwd } : {}) };
  const toggleOpen = (name: string) => setOpened(prev => { const next = new Set(prev); if (!next.delete(name)) next.add(name); return next; });
  const saved = async () => { await reload(); return t('context.saved'); };
  const toggleRow = (row: Row) => {
    if (row.rowLocked || (!row.rowChangeableOn && row.rowRestore === null)) return;
    // 列のどれも持っていない名前を行のスイッチで初めてつなぐとき（クラウドのホストの、ほかのエージェントの設定の定義）は、マスと同じように確かめる
    const unowned = row.group === 'agent' && row.kind === 'config' && !(row.origins ?? []).some(a => matrix.agents.includes(a));
    if (unowned && !row.rowChangeableOn && row.rowRestore === 'default' && !confirmed.current.has(row.key)) {
      setAsk({ key: row.key, agent: matrix.agents[0] });
      return;
    }
    return status.run(async () => {
      await source.request('setMcpRow', { name: row.key, on: !row.rowChangeableOn, ...where });
      return saved();
    });
  };
  const writeCell = (row: Row, agent: string, on: boolean) => status.run(async () => {
    await source.request('setMcpAgent', { name: row.key, agent, on, ...where });
    return saved();
  });
  const toggleCell = (row: Row, agent: string) => {
    const on = row.cells[agent].state !== 'on';
    // 持っていないエージェントへ広げる（他のエージェントの設定の MCP をつなぐ）ときだけ、名前ごとに 1 回確かめる
    const spreading = on && row.group === 'agent' && row.kind === 'config' && !(row.origins ?? []).includes(agent);
    if (spreading && !confirmed.current.has(row.key)) { setAsk({ key: row.key, agent }); return; }
    return writeCell(row, agent, on);
  };
  const confirmSpread = (row: Row) => {
    if (!ask) return;
    confirmed.current.add(row.key);
    setAsk(null);
    writeCell(row, ask.agent, true);
  };
  /** この行を、フォルダーの上の設定から受け継ぐ値に戻したあとの、受け継ぎ元（無ければ、この PC の設定） */
  const parentOf = (key: string): string | null => {
    const mine = pathKey(place.folder);
    const up = (view?.places ?? []).filter(p => !p.current && p.path && mine.startsWith(`${pathKey(p.path)}/`))
      .sort((a, b) => pathKey(b.path).length - pathKey(a.path).length);
    for (const p of up) if (p.kinds?.mcp?.rows?.[key]) return p.kinds.mcp.rows[key] ?? null;
    return null;
  };
  const revert = (row: Row) => void status.run(async () => {
    const from = parentOf(row.key);
    await source.request('setContextSettings', { place: place.folder, cwd: place.folder, kind: 'mcp', revertRows: [row.key] });
    await reload();
    return t('context.scope.reverted', { from: inheritedFrom(from, place.hostName) });
  });
  const login = (name: string) => {
    if (remoteWindow()) { note(name, { text: t('remote.loginOnHost') }); return Promise.resolve(false); }
    return status.run(async () => {
      const started = await source.request('mcpAuthStart', { name });
      note(name, { text: t('mcp.loginFlow.continue'), url: /^https?:\/\//i.test(started?.url ?? '') ? started.url : undefined });
      await reload();
    });
  };
  const check = (name: string) => status.run(async () => {
    note(name, { text: t('mcp.checkResult.checking') });
    const r = await source.request('mcpReconnect', { name, ...(place.cwd ? { cwd: place.cwd } : {}) });
    note(name, {
      text: r.status === 'connected' ? t('mcp.checkResult.connected', { count: r.tools })
        : r.status === 'needs-auth' ? (r.reason ? t('mcp.checkResult.needsLoginWith', { reason: r.reason }) : t('mcp.checkResult.needsLogin'))
          : r.reason ? t('mcp.checkResult.failedWith', { reason: r.reason }) : t('mcp.checkResult.failed'),
    });
    await reload();
  });
  const logout = (name: string) => status.run(async () => {
    const r = await source.request('mcpAuthLogout', { name });
    note(name, { text: r?.revoked ? t('mcp.loggedOutRevoked') : t('mcp.loggedOut') });
    await reload();
  });
  const askDelete = (name: string) => {
    if (armed !== name) { setArmed(name); setTimeout(() => setArmed(c => (c === name ? null : c)), CONFIRM_MS); return; }
    setArmed(null);
    void status.run(async () => {
      await source.request('deletePlyMcp', { name });
      note(name, null);
      setOpened(prev => { const next = new Set(prev); next.delete(name); return next; });
      return saved();
    });
  };
  const rename = () => {
    if (!renaming) return;
    const to = renaming.to.trim();
    const from = renaming.name;
    setRenaming(null);
    if (!to || to === from) return;
    void status.run(async () => {
      await source.request('renamePlyMcp', { name: from, to });
      note(from, null);
      setOpened(prev => { const next = new Set(prev); next.delete(from); next.add(to); return next; });
      return saved();
    });
  };
  const edit = (name: string) => void status.run(async () => {
    const read = await source.request('readPlyMcp', { name });
    const next = draftFrom(read?.name ?? name, read?.value ?? {});
    setDraft(!browserLogin && next.auth === 'oauth' ? { ...next, auth: 'token' } : next);
  });
  const submit = async (value: McpDraft): Promise<string | null> => {
    let built: Record<string, unknown>;
    try { built = buildValue(value, key => t(key)); } catch (e) { return (e as Error).message; }
    if (!value.name.trim()) return t('mcp.error.name');
    const name = value.name.trim();
    try {
      const queued = stopped && !value.existing;
      if (queued) setDraft(null);
      const result = await source.request('savePlyMcp', { name, value: built, mode: value.existing ? 'edit' : 'add', revision: registry?.revision });
      if (!queued) setDraft(null);
      setOpened(prev => new Set(prev).add(name));
      if (result?.oauthReset) note(name, { text: t('mcp.oauthReset') });
      if (!value.existing && built.auth === 'oauth') await login(name);
      else if (!value.existing) await check(name);
      else await reload();
      status.say(t('context.saved'));
      return null;
    } catch (error) {
      return value.token || value.clientSecret || value.headers.length || value.env.length || value.commandLine
        ? t('stopped.rejected') : (error as Error).message;
    }
  };

  const registered = new Map((registry?.servers ?? []).map(s => [s.name, s]));
  const renderRow = (row: Row) => {
        const own = row.group === 'agent';
        const reg = own ? undefined : registered.get(row.name);
        const called = calledOf(row);
        const on = Boolean(row.on);
        const locks = matrix.agents.some(a => ['locked', 'blocked'].includes(row.cells[a]?.mode));
        const lockedOn = matrix.agents.filter(a => row.cells[a]?.mode !== 'toggle' && row.cells[a]?.mode !== 'none' && row.cells[a]?.state === 'on');
        const changeable = Boolean(row.rowChangeableOn);
        const locked = !changeable && row.rowRestore === null && (Boolean(row.rowLocked) || locks);
        const state: SwitchState = row.rowMixed ? 'mixed' : row.on ? 'true' : 'false';
        const next: SwitchNext = changeable ? 'off' : row.rowRestore === 'was' ? 'restore' : 'on';
        const fixedReasons = lockedOn.map(a => lockReasonText(agentName(a), row.cells[a]));
        let disabledReason: string | null = null;
        if (row.rowLocked || locked) {
          const lockAgent = lockedOn[0] ?? matrix.agents.find(a => ['locked', 'blocked'].includes(row.cells[a]?.mode));
          disabledReason = lockAgent ? lockReasonText(agentName(lockAgent), row.cells[lockAgent]) : t('mcp.matrix.locked');
        }
        const at = current[row.key] ?? null;
        const changedHere = place.isFolder && Boolean(at) && pathKey(at) === pathKey(place.folder);
        const authLine = [
          reg?.auth === 'oauth' ? stateText(reg.authStatus?.state) : '',
          reg?.authStatus?.needsScope ? t('mcp.describe.needsScope') : '',
          reg?.pending?.length ? t('mcp.describe.pending') : '',
          reg?.authStatus?.message && !reg.authStatus.needsScope ? reg.authStatus.message : '',
          notes[row.name]?.text ?? '',
        ].filter(Boolean);
        const parentFrom = changedHere ? parentOf(row.key) : null;
        const isOpen = opened.has(row.name);
        const authState = reg?.auth === 'oauth' ? reg.authStatus?.state ?? '' : '';
        // ログインが要る行は、開かなくてもここから始められる。フォルダーの範囲では、開いた中のボタンを使う
        const loginHere = host && browserLogin && !remoteWindow() && LOGIN_NEEDED.includes(authState);
        const line = [
          row.kind === 'plugin' ? t('mcp.matrix.pluginNote', { plugin: row.plugin }) : '',
          row.kind === 'connector' && row.needsAuth ? t('mcp.state.signedOut') : '',
          ...authLine,
          place.isFolder && !changedHere ? parentNote(at) : '',
        ].filter(Boolean).join(' · ');
        return <div key={row.key}>
          <PluginRow className="ag" data-key={row.key} saveKey={row.key} name={row.name} off={!(on || locks)} icon={<KindIcon row={row} />}
            open={own ? undefined : isOpen} onToggle={own ? undefined : () => toggleOpen(row.name)}
            strong={LOGIN_TROUBLE.includes(authState) || (row.kind === 'connector' && Boolean(row.needsAuth))}
            sub={line && <>{line}
              {notes[row.name]?.url && <> <a className="cx-link" href={notes[row.name].url} target="_blank" rel="noreferrer">{t('mcp.loginFlow.link')}</a></>}
            </>}
            marks={<>
              {own && <OriginMarks row={row} />}
              {changedHere && <ChangedMark reset={scopedReset({
                changed: true, scope: place.scope, scopes: place.scopes, name: row.name,
                parentName: parentFrom ? baseName(parentFrom) : undefined, onReset: () => revert(row),
              })} />}
            </>}>
            {loginHere && <Button className="btn btn-primary plg-login" onClick={() => void login(row.name)}>
              {authState === 'signed-out' ? t('mcp.login') : t('mcp.loginAgain')}</Button>}
            <WholeSwitch state={state} next={next} name={called} fixed={Boolean(row.rowFixed) && !changeable}
              fixedReason={joinLockReasons(fixedReasons)} disabledReason={disabledReason} saveKey={row.key} onToggle={() => toggleRow(row)} />
            <AgentStrip name={called} solo={row.kind !== 'config'}>
              {matrix.agents.map(a => {
                const cell = row.cells[a];
                if (!cell || cell.mode === 'none') return <AgentChip key={a} agent={a} cell={null} name={called} ariaLabelKey="mcp.matrix.agentAria" />;
                if (cell.mode !== 'toggle') return <AgentChip key={a} agent={a} name={called} ariaLabelKey="mcp.matrix.agentAria"
                  cell={{ locked: true, on: cell.state === 'on', mode: cell.mode, tip: cell.tip, reason: cell.reason }} />;
                if (cell.state === 'off' && !on) return <AgentChip key={a} agent={a} cell={null} name={called} ariaLabelKey="mcp.matrix.agentAria" />;
                return <AgentChip key={a} agent={a} name={called} ariaLabelKey="mcp.matrix.agentAria" cell={{ on: cell.state === 'on' }}
                  saveKey={`${row.key}/${a}`} onToggle={() => toggleCell(row, a)} />;
              })}
            </AgentStrip>
          </PluginRow>
          {ask?.key === row.key && <AskBox label={t('mcp.matrix.askAria', { name: row.name, to: agentName(ask.agent) })}
            question={t('mcp.matrix.ask', { from: agentName(row.origins?.[0] ?? ''), name: row.name, to: agentName(ask.agent) })}
            confirm={t('mcp.matrix.confirm')} autoFocus onCancel={() => setAsk(null)} onConfirm={() => confirmSpread(row)} />}
          {isOpen && reg && <div className="cx-peek">
            <div className="fm facts">
              <span className="k">{t('mcp.fact.transport')}</span>
              <span className="v">{reg.transport === 'stdio' ? t('mcp.transport.stdio') : reg.transport === 'sse' ? t('mcp.transport.sse') : t('mcp.transport.url')}</span>
              {reg.url && <><span className="k">{t('mcp.fact.endpoint')}</span><span className="v">{reg.url}</span></>}
              <span className="k">{t('mcp.fact.auth')}</span>
              <span className="v">{
                reg.auth === 'bearer' ? t('mcp.auth.token')
                  : reg.auth === 'headers' ? t('mcp.auth.headersWith', { names: (reg.headerNames ?? []).join(', ') })
                    : reg.auth === 'oauth' ? t('mcp.auth.oauth') : t('mcp.auth.none')
              }</span>
              {Boolean(reg.envKeys?.length) && <><span className="k">{t('mcp.fact.env')}</span><span className="v">{reg.envKeys!.map(k => `${k}=${MASK}`).join('  ')}</span></>}
              {reg.authStatus?.expiresAt ? <><span className="k">{t('mcp.fact.expires')}</span><span className="v">{fmt.dateTime(reg.authStatus.expiresAt)}</span></> : null}
            </div>
            {browserLogin && reg.auth === 'oauth' && remoteWindow() && <p className="remote-login-note">{t('remote.loginOnHost')}</p>}
            {renaming?.name === row.name && <div className="cx-inline">
              <Input value={renaming.to} aria-label={t('mcp.newName')} autoComplete="off" spellCheck={false} autoFocus
                onChange={e => setRenaming({ name: row.name, to: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); rename(); } }} />
              <Button className="btn btn-quiet" onClick={rename}>{t('mcp.change')}</Button>
              <CloseButton onClick={() => setRenaming(null)} />
            </div>}
            <div className="acts">
              {host && <Button className="btn btn-quiet" onClick={() => edit(row.name)}>{t('mcp.edit')}</Button>}
              {host && <Button className="btn" onClick={() => setRenaming({ name: row.name, to: row.name })}>{t('mcp.rename')}</Button>}
              {browserLogin && reg.auth === 'oauth' && !remoteWindow() && !loginHere && <Button className="btn" onClick={() => void login(row.name)}>
                {reg.authStatus?.state === 'signed-in' ? t('mcp.loginAgain') : t('mcp.login')}</Button>}
              {browserLogin && reg.auth === 'oauth' && reg.authStatus?.state === 'signed-in' && <Button className="btn" onClick={() => void logout(row.name)}>{t('mcp.logout')}</Button>}
              <Button className="btn" onClick={() => void check(row.name)}>{t('mcp.check')}</Button>
              {host && <Button className="btn" onClick={() => askDelete(row.name)}>{armed === row.name ? t('mcp.deleteConfirm') : t('mcp.delete')}</Button>}
            </div>
          </div>}
        </div>;
  };

  // 同じサービスのコネクターが使われている間は、プラグインの MCP は一覧に出ない（コネクターを止めると現れる。Claude Code の動き）
  const lower = (s: unknown) => String(s ?? '').toLowerCase();
  const connectorOn = (row: Row) => matrix.rows.some(c => c.kind === 'connector' && c.cells.claude?.state === 'on' && [lower(row.name), lower(row.plugin)].includes(lower(c.name)));
  const agentRows = matrix.rows.filter(row => row.group === 'agent' && (row.kind !== 'plugin' || !connectorOn(row)));
  const accounts = Array.isArray(matrix.connectorAccounts) ? matrix.connectorAccounts : [];
  // 変えたものがあれば開いておく: エージェントが持つ名前を止めた・持たないエージェントへ広げた・プラグインやコネクターを止めた
  const touched = (row: Row) => matrix.agents.some(a => {
    const cell = row.cells[a];
    if (cell?.mode !== 'toggle') return false;
    return (row.origins ?? []).includes(a) ? cell.state === 'off' : cell.state === 'on';
  });
  // 上の一覧はファイルやコネクターの数、下はアカウントの数。たたみの見出しには両方を足して出す
  const ownCount = agentRows.length + accounts.length;
  return <>
    <SettingSection title={t('settings.plugins.mcpTitle')} help={t('settings.plugins.help.mcp')}>
      {!host && <p className="cx-sub">{selected.remote ? t('settingsHost.mcpEdit', { name: selected.name }) : t('settings.plugins.mcpPcWide')}</p>}
      {host && selected.remote && !browserLogin && <p className="cx-sub">{t('settingsHost.mcpLogin', { name: selected.name })}</p>}
      <div className="cx-list" role="group" aria-label={t('settings.tab.mcp')}>
        {rows.map(renderRow)}
        {!rows.length && !draft && <p className="cx-empty">{t('settings.plugins.mcpEmpty')}</p>}
        {host && (draft
          ? <McpForm draft={draft} encrypted={registry?.storage?.encrypted !== false} onChange={setDraft} onSubmit={submit} />
          : <AddButton label={t('mcp.add')} onClick={() => setDraft(newDraft(browserLogin ? 'oauth' : 'token'))} />)}
      </div>
    </SettingSection>
    {(agentRows.length > 0 || matrix.connectors === 'reading' || accounts.length > 0) && <SettingSection>
      <AgentOwn note={t('settings.plugins.agentOwn.noteMcp')}
        count={ownCount} autoOpen={agentRows.some(touched) || agentRows.some(row => current[row.key])}>
        <div className="cx-list" role="group" aria-label={t('settings.plugins.agentOwn.title', { n: ownCount })}>
          {agentRows.map(renderRow)}
          {matrix.connectors === 'reading' && <div className="cx-row wait">
            <span className="cx-ic" data-kind="connector"><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICON.connector} /></svg></span>
            <span className="t"><span className="p">{t('mcp.matrix.searching')}</span></span>
          </div>}
          {!agentRows.length && !accounts.length && matrix.connectors !== 'reading' && <p className="cx-empty">{t('context.scope.sec.nothing')}</p>}
        </div>
        {accounts.length > 0 && <ConnectorAccounts accounts={accounts} source={source} cwd={place.cwd} reload={reload} run={status.run} />}
      </AgentOwn>
    </SettingSection>}
    {host && <LoginDetails source={source} url={registry?.settings?.clientMetadataUrl ?? ''} error={registryError} run={status.run} />}
    {status.node}
  </>;
}

/** ログインの詳細設定（クライアント ID の文書の URL）。入れてあれば、初めから開いておく */
function LoginDetails({ source, url, error, run }: {
  source: PluginsSource; url: string; error: Error | null; run: (action: () => Promise<string | void>) => Promise<boolean>;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [value, setValue] = useState<string | null>(null);
  const current = value ?? url;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await source.request('setPlyMcpSettings', { clientMetadataUrl: current.trim() || null });
      return t('context.saved');
    });
  };
  return <SettingSection item="mcp.browserLogin">
    <Fold title={t('mcp.advanced.summary')} open={open ?? Boolean(url)} onToggle={setOpen}>
      {error ? <LoadState error={error} loading={false} />
        : <SettingRow item="mcp.browserLogin" label={t('mcp.advanced.aria')} help={t('mcp.advanced.desc')} wide>
          <form className="plg-inline" onSubmit={submit}>
            <Input value={current} placeholder="https://" aria-label={t('mcp.advanced.aria')}
              autoComplete="off" spellCheck={false} onChange={event => setValue(event.target.value)} />
            <Button className="btn btn-quiet" type="submit">{t('mcp.save')}</Button>
          </form>
        </SettingRow>}
    </Fold>
  </SettingSection>;
}

function PairsField({ label, keyLabel, addLabel, pairs, onChange }: {
  label: string; keyLabel: string; addLabel: string; pairs: Pair[]; onChange: (next: Pair[]) => void;
}) {
  const patch = (index: number, next: Partial<Pair>) => onChange(pairs.map((p, i) => (i === index ? { ...p, ...next } : p)));
  return <div className="mcp-field">
    <span>{label}</span>
    <div className="mcp-pairs">
      {pairs.map((p, index) => <div className="mcp-pair" key={index}>
        <Input className="mono" aria-label={keyLabel} placeholder={keyLabel} value={p.key} autoComplete="off" onChange={e => patch(index, { key: e.target.value })} />
        <Input type="password" autoComplete="off" aria-label={t('mcp.sheet.value')} value={p.value}
          placeholder={p.masked ? t('mcp.sheet.keep') : p.missing ? t('mcp.sheet.missing') : t('mcp.sheet.value')}
          onChange={e => patch(index, { value: e.target.value })} />
        <Button className="tbtn" title={t('mcp.sheet.remove')} aria-label={t('mcp.sheet.removeAria', { label: keyLabel })}
          onClick={() => onChange(pairs.filter((_, i) => i !== index))}>×</Button>
      </div>)}
      <Button className="btn" onClick={() => onChange([...pairs, { key: '', value: '', masked: false, missing: false }])}>{addLabel}</Button>
    </div>
  </div>;
}

function McpForm({ draft, encrypted, onChange, onSubmit }: {
  draft: McpDraft; encrypted: boolean; onChange: (next: McpDraft | null) => void; onSubmit: (value: McpDraft) => Promise<string | null>;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const patch = (next: Partial<McpDraft>) => onChange({ ...draft, ...next });
  const isUrl = draft.kind === 'url';
  const shows = useShows();
  const oauth: [McpAuth, string][] = shows('mcp.browserLogin') ? [['oauth', t('mcp.auth.oauth')]] : [];
  const authChoices: [McpAuth, string][] = [...oauth, ['token', t('mcp.auth.token')], ['headers', t('mcp.auth.headers')], ['none', t('mcp.auth.none')]];
  const title = draft.existing ? t('mcp.sheet.editTitle', { name: draft.name }) : t('mcp.add');
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { setError(await onSubmit(draft) ?? ''); } finally { setBusy(false); }
  };
  return <form className="cx-card mcp-form" aria-label={title} onSubmit={go}>
    <div className="cx-khead">
      <h5>{title}</h5>
      <CloseButton onClick={() => onChange(null)} />
    </div>
    <label className="mcp-field">{t('mcp.sheet.name')}
      <Input className="mono" value={draft.name} placeholder="github" readOnly={draft.existing} autoComplete="off" onChange={e => patch({ name: e.target.value })} />
    </label>
    <div className="mcp-field">
      <span id="mcpKind">{t('mcp.fact.transport')}</span>
      <div className="cx-seg" role="group" aria-labelledby="mcpKind">
        {([['url', t('mcp.transport.url'), t('mcp.sheet.urlDesc')], ['cmd', t('mcp.transport.stdio'), t('mcp.sheet.cmdDesc')]] as const).map(([id, name, desc]) =>
          <ChoiceButton key={id} className="cx-opt" checked={draft.kind === id} onClick={() => patch({ kind: id })}>
            <b>{name}</b><span>{desc}</span>
          </ChoiceButton>)}
      </div>
    </div>
    {!isUrl && <>
      <label className="mcp-field">{t('mcp.sheet.command')}
        <Input className="mono" value={draft.commandLine} placeholder="npx -y @modelcontextprotocol/server-github" autoComplete="off"
          onChange={e => patch({ commandLine: e.target.value })} />
      </label>
      <PairsField label={t('mcp.fact.env')} keyLabel={t('mcp.sheet.name')} addLabel={t('mcp.sheet.addEnv')} pairs={draft.env} onChange={env => patch({ env })} />
    </>}
    {isUrl && <>
      <label className="mcp-field">URL
        <Input className="mono" value={draft.url} placeholder="https://api.example.com/mcp" autoComplete="off" onChange={e => patch({ url: e.target.value })} />
      </label>
      <div className="mcp-field">
        <span id="mcpAuth">{t('mcp.fact.auth')}</span>
        <div className="cx-chips" role="group" aria-labelledby="mcpAuth">
          {authChoices.map(([id, label]) => <Button key={id} type="button" className="cx-chip" aria-pressed={draft.auth === id} onClick={() => patch({ auth: id })}>{label}</Button>)}
        </div>
        {draft.auth === 'oauth' && <>
          <p className="mcp-note">{t('mcp.sheet.oauthNote')}</p>
          <details className="cx-fold" open={Boolean(draft.clientId)}>
            <summary>{t('mcp.sheet.appReg')}</summary>
            <Input value={draft.clientId} placeholder={t('mcp.sheet.clientId')} aria-label={t('mcp.sheet.clientId')} autoComplete="off" onChange={e => patch({ clientId: e.target.value })} />
            <Input type="password" value={draft.clientSecret} autoComplete="off" aria-label={t('mcp.sheet.clientSecret')}
              placeholder={draft.base.oauth?.clientSecret ? t('mcp.sheet.keep') : t('mcp.sheet.clientSecretOptional')} onChange={e => patch({ clientSecret: e.target.value })} />
          </details>
        </>}
        {draft.auth === 'token' && <Input type="password" value={draft.token} autoComplete="off" aria-label={t('mcp.auth.token')}
          placeholder={draft.base.bearerToken === MASK ? t('mcp.sheet.keep') : t('mcp.sheet.pasteToken')} onChange={e => patch({ token: e.target.value })} />}
        {draft.auth === 'headers' && <PairsField label="" keyLabel={t('mcp.sheet.headerName')} addLabel={t('mcp.sheet.addHeader')} pairs={draft.headers} onChange={headers => patch({ headers })} />}
        {draft.auth === 'none' && <p className="mcp-note">{t('mcp.sheet.noneNote')}</p>}
      </div>
    </>}
    <p className="mcp-note">{encrypted ? t('mcp.storage.sheetEncrypted') : t('mcp.storage.sheetBase')}</p>
    {error && <p className="mcp-error" role="alert">{error}</p>}
    <div className="mcp-acts">
      <Button type="submit" className="btn btn-primary" disabled={busy}>
        {draft.existing ? t('mcp.save') : isUrl && draft.auth === 'oauth' ? t('mcp.sheet.addLogin') : t('mcp.sheet.addTry')}
      </Button>
    </div>
  </form>;
}
