import { useEffect, useState } from 'react';
import { t, fmt } from '../../../../i18n.mjs';
import { agentName, rememberAgentNames } from '../../../../agent-brands.mjs';
import { joinLockReasons, lockReasonText } from '../../../../lock-tip.mjs';
import {
  AgentChip, AgentStrip, ChangedMark, CONFIRM_MS, LoadState, NoFolder, WholeSwitch, inheritedFrom, useBrands, useLoad, usePluginPlace, useStatus,
  type PluginsSource, type SwitchNext, type SwitchState,
} from './shared';
import { Button } from '../../../components/Button';
import { Input } from '../../../components/Input';
import { ChoiceButton } from '../../../components/Switch';
import { MASK, McpFormError, buildValue, draftFrom, newDraft, type McpAuth, type McpDraft, type Pair } from './mcpValue';

type Cell = { mode: 'toggle' | 'locked' | 'blocked' | 'none'; state: 'on' | 'off'; tip?: string; reason?: string };
type Row = {
  key: string; name: string; kind: string; group: 'agent' | 'ply'; transport: string; cells: Record<string, Cell>;
  on?: boolean; rowSwitchOn?: boolean; rowMixed?: boolean; rowFixed?: boolean; rowChangeableOn?: boolean;
  rowRestore?: string | null; rowLocked?: boolean; registered?: boolean;
};
type Matrix = { agents: string[]; rows: Row[]; labels?: Record<string, string> };
type Registration = {
  name: string; transport: string; url?: string; auth?: string; headerNames?: string[]; envKeys?: string[];
  authStatus?: { state?: string; expiresAt?: number; needsScope?: boolean; message?: string }; pending?: unknown[];
};
type Registry = { servers: Registration[]; storage?: { encrypted?: boolean }; revision?: unknown };
type View = { places?: { current?: boolean; kinds?: { mcp?: { rows?: Record<string, string | null> } } }[] };
type Loaded = { matrix: Matrix | null; registry: Registry | null; view: View | null };
type Note = { text: string; url?: string };

const pathKey = (p: string | null | undefined) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const remoteWindow = () => Boolean((globalThis as { window?: { plyRemote?: unknown } }).window?.plyRemote);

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

function TransportIcon({ transport }: { transport: string }) {
  return <span className="cx-ic" data-kind={transport === 'stdio' ? 'stdio' : 'url'} title={transportName(transport)}>
    {transport === 'stdio'
      ? <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 8 4 4-4 4M12 16h7" /></svg>
      : <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M4 12h16M12 4c3 3 3 13 0 16M12 4c-3 3-3 13 0 16" /></svg>}
  </span>;
}

/** 外部 MCP。Pleiad に登録したものだけを、エージェントごとに渡す・渡さないで切り替える */
export function McpSettings({ source }: { source: PluginsSource }) {
  const place = usePluginPlace();
  useBrands(source);
  const status = useStatus();
  const { data, error, reload } = useLoad<Loaded>(source, async () => {
    const [matrix, registry, view] = await Promise.all([
      source.request('mcpMatrix', { ...(place.cwd ? { cwd: place.cwd } : {}), place: place.place, refresh: false }),
      source.request('listPlyMcp', {}).catch(() => null),
      place.folder ? source.request('contextSettings', { cwd: place.folder }).catch(() => null) : Promise.resolve(null),
    ]);
    rememberAgentNames(matrix?.labels);
    return { matrix, registry, view };
  }, [place.place], !place.noFolder);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [draft, setDraft] = useState<McpDraft | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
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
  if (!data?.matrix) return <LoadState error={error} loading={!error} />;

  const { matrix, registry, view } = data;
  const host = !place.isFolder;
  const rows = matrix.rows.filter(row => row.group === 'ply');
  const current = view?.places?.find(p => p.current)?.kinds?.mcp?.rows ?? {};
  const where = { place: place.place, ...(place.cwd ? { cwd: place.cwd } : {}) };
  const toggleOpen = (name: string) => setOpened(prev => { const next = new Set(prev); if (!next.delete(name)) next.add(name); return next; });
  const saved = async () => { await reload(); return t('context.saved'); };
  const toggleRow = (row: Row) => {
    if (row.rowLocked || (!row.rowChangeableOn && row.rowRestore === null)) return;
    void status.run(async () => {
      await source.request('setMcpRow', { name: row.key, on: !row.rowChangeableOn, ...where });
      return saved();
    });
  };
  const toggleCell = (row: Row, agent: string) => void status.run(async () => {
    await source.request('setMcpAgent', { name: row.key, agent, on: row.cells[agent].state !== 'on', ...where });
    return saved();
  });
  const revert = (row: Row) => void status.run(async () => {
    await source.request('setContextSettings', { place: place.folder, cwd: place.folder, kind: 'mcp', revertRows: [row.key] });
    await reload();
    return t('context.scope.reverted', { from: inheritedFrom(null) });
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
    setDraft(draftFrom(read?.name ?? name, read?.value ?? {}));
  });
  const submit = async (value: McpDraft): Promise<string | null> => {
    let built: Record<string, unknown>;
    try { built = buildValue(value, key => t(key)); } catch (e) { return (e as Error).message; }
    if (!value.name.trim()) return t('mcp.error.name');
    const name = value.name.trim();
    try {
      const result = await source.request('savePlyMcp', { name, value: built, mode: value.existing ? 'edit' : 'add', revision: registry?.revision });
      setDraft(null);
      setOpened(prev => new Set(prev).add(name));
      if (result?.oauthReset) note(name, { text: t('mcp.oauthReset') });
      if (!value.existing && built.auth === 'oauth') await login(name);
      else if (!value.existing) await check(name);
      else await reload();
      status.say(t('context.saved'));
      return null;
    } catch (e) { return (e as Error).message; }
  };

  const registered = new Map((registry?.servers ?? []).map(s => [s.name, s]));
  return <div className="cx-block">
    {host ? null : <p className="cx-sub">{t('settings.plugins.mcpPcWide')}</p>}
    <div className="cx-list" role="group" aria-label={t('settings.nav.mcp')}>
      {rows.map(row => {
        const reg = registered.get(row.name);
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
        const isOpen = opened.has(row.name);
        return <div key={row.key}>
          <div className={`cx-row ag${on || locks ? '' : ' off'}`} data-key={row.key}>
            <span className="cx-open">
              <TransportIcon transport={row.transport} />
              <span className="t">
                <span className="nl">
                  <Button className="cx-tog nm" aria-expanded={isOpen} onClick={() => toggleOpen(row.name)}>{row.name}</Button>
                  {changedHere && <ChangedMark name={row.name} parentName={null} onRevert={() => revert(row)} />}
                </span>
                {(authLine.length > 0 || (place.isFolder && !changedHere)) && <span className="p">
                  {[...authLine, ...(place.isFolder && !changedHere ? [inheritedFrom(at)] : [])].join(' · ')}
                  {notes[row.name]?.url && <> <a className="cx-link" href={notes[row.name].url} target="_blank" rel="noreferrer">{t('mcp.loginFlow.link')}</a></>}
                </span>}
              </span>
            </span>
            <WholeSwitch state={state} next={next} name={row.name} fixed={Boolean(row.rowFixed) && !changeable}
              fixedReason={joinLockReasons(fixedReasons)} disabledReason={disabledReason} onToggle={() => toggleRow(row)} />
            <AgentStrip name={row.name}>
              {matrix.agents.map(a => {
                const cell = row.cells[a];
                if (!cell || cell.mode === 'none') return <AgentChip key={a} agent={a} cell={null} name={row.name} ariaLabelKey="mcp.matrix.agentAria" />;
                if (cell.mode !== 'toggle') return <AgentChip key={a} agent={a} name={row.name} ariaLabelKey="mcp.matrix.agentAria"
                  cell={{ locked: true, on: cell.state === 'on', mode: cell.mode, tip: cell.tip, reason: cell.reason }} />;
                if (cell.state === 'off' && !on) return <AgentChip key={a} agent={a} cell={null} name={row.name} ariaLabelKey="mcp.matrix.agentAria" />;
                return <AgentChip key={a} agent={a} name={row.name} ariaLabelKey="mcp.matrix.agentAria" cell={{ on: cell.state === 'on' }}
                  onToggle={() => toggleCell(row, a)} />;
              })}
            </AgentStrip>
          </div>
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
            {reg.auth === 'oauth' && remoteWindow() && <p className="remote-login-note">{t('remote.loginOnHost')}</p>}
            {renaming?.name === row.name && <div className="cx-inline">
              <Input value={renaming.to} aria-label={t('mcp.newName')} autoComplete="off" spellCheck={false} autoFocus
                onChange={e => setRenaming({ name: row.name, to: e.target.value })}
                onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); rename(); } }} />
              <Button className="btn btn-quiet" onClick={rename}>{t('mcp.change')}</Button>
              <Button className="tbtn" aria-label={t('settings.plugins.close')} title={t('settings.plugins.close')} onClick={() => setRenaming(null)}>×</Button>
            </div>}
            <div className="acts">
              {host && <Button className="btn" onClick={() => edit(row.name)}>{t('mcp.edit')}</Button>}
              {host && <Button className="btn" onClick={() => setRenaming({ name: row.name, to: row.name })}>{t('mcp.rename')}</Button>}
              {reg.auth === 'oauth' && !remoteWindow() && <Button className="btn" onClick={() => void login(row.name)}>
                {reg.authStatus?.state === 'signed-in' ? t('mcp.loginAgain') : t('mcp.login')}</Button>}
              {reg.auth === 'oauth' && reg.authStatus?.state === 'signed-in' && <Button className="btn" onClick={() => void logout(row.name)}>{t('mcp.logout')}</Button>}
              <Button className="btn" onClick={() => void check(row.name)}>{t('mcp.check')}</Button>
              {host && <Button className="btn" onClick={() => askDelete(row.name)}>{armed === row.name ? t('mcp.deleteConfirm') : t('mcp.delete')}</Button>}
            </div>
          </div>}
        </div>;
      })}
      {!rows.length && !draft && <p className="cx-empty">{t('settings.plugins.mcpEmpty')}</p>}
      {host && (draft
        ? <McpForm draft={draft} encrypted={registry?.storage?.encrypted !== false} onChange={setDraft} onSubmit={submit} />
        : <Button className="cx-add" onClick={() => setDraft(newDraft())}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('mcp.add')}
        </Button>)}
    </div>
    {status.node}
  </div>;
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
  const authChoices: [McpAuth, string][] = [['oauth', t('mcp.auth.oauth')], ['token', t('mcp.auth.token')], ['headers', t('mcp.auth.headers')], ['none', t('mcp.auth.none')]];
  const title = draft.existing ? t('mcp.sheet.editTitle', { name: draft.name }) : t('mcp.add');
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { setError(await onSubmit(draft) ?? ''); } finally { setBusy(false); }
  };
  return <form className="cx-card mcp-form" aria-label={title} onSubmit={go}>
    <div className="cx-khead">
      <h5>{title}</h5>
      <Button className="tbtn" aria-label={t('settings.plugins.close')} title={t('settings.plugins.close')} onClick={() => onChange(null)}>×</Button>
    </div>
    <label className="mcp-field">{t('mcp.sheet.name')}
      <Input className="mono" value={draft.name} placeholder="github" readOnly={draft.existing} autoComplete="off" onChange={e => patch({ name: e.target.value })} />
    </label>
    <div className="mcp-field">
      <span id="mcpKind">{t('mcp.fact.transport')}</span>
      <div className="cx-seg" role="radiogroup" aria-labelledby="mcpKind">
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
