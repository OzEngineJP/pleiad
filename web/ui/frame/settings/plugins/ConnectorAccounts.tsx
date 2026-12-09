import { useEffect, useRef, useState } from 'react';
import { t } from '../../../../i18n.mjs';
import { ensureLockTips } from '../../../../lock-tip.mjs';
import { Button } from '../../../components/Button';
import { Switch } from '../../../components/Switch';
import { LockGlyph, type PluginsSource } from './shared';

/*
 * 登録した Claude アカウントごとの claude.ai のコネクター（エージェント自身の設定の下）。
 * 切り替えに確認の画面は置かない。サーバーの検査に合わなければ、オンにする向きだけを鍵で止めて理由を出す
 * （オンのまま止まっているときは、オフにする向きは押せる）。
 */
export type ConnectorAccount = {
  id: string; name: string; usageLogin?: string | null; status?: string; enabled?: boolean;
  connectors?: string[] | null; needsAuth?: string[]; reading?: boolean; readFailed?: boolean;
  blockKind?: string; blockScope?: string; blockMessage?: string; moved?: { shared?: string[]; archived?: string[] };
};

const blockKey = (r: ConnectorAccount) => (r.blockKind === 'env' && r.blockScope === 'settings' ? 'settings' : (r.blockKind ?? 'login'));
/** 行の状態: off（使える・オフ）/ on（使える・オン）/ nologin / blocked（止める条件。オンのままのこともある） */
function stateOf(r: ConnectorAccount): 'nologin' | 'off' | 'on' | 'blocked' {
  if (!r.usageLogin) return 'nologin';
  return r.status === 'ok' ? (r.enabled ? 'on' : 'off') : 'blocked';
}

function statusText(r: ConnectorAccount, busy: boolean): string {
  const st = stateOf(r);
  if (st === 'nologin') return t('mcp.accounts.status.nologin');
  if (st === 'off') return t('mcp.accounts.status.off');
  if (st === 'blocked') {
    // i18n-dynamic: mcp.accounts.status.
    const why = t(`mcp.accounts.status.${blockKey(r)}`);
    return r.enabled ? t('mcp.accounts.status.stopped', { why }) : t('mcp.accounts.status.unusable', { why });
  }
  if (!Array.isArray(r.connectors)) return r.readFailed && !r.reading && !busy ? t('mcp.accounts.status.readFailed') : t('mcp.accounts.status.reading');
  const n = r.connectors.length;
  const auth = (r.needsAuth ?? []).length;
  if (!n) return t('mcp.accounts.status.none');
  return auth ? t('mcp.accounts.status.onAuth', { n: n - auth, auth }) : t('mcp.accounts.status.on', { n });
}

/** オンにする向きを止める理由（鍵の上の文）。止めていなければ null */
function lockReason(r: ConnectorAccount): string | null {
  const st = stateOf(r);
  if (st === 'nologin') return t('mcp.accounts.tip.nologin', { name: r.name });
  if (st !== 'blocked' || r.enabled) return null;
  const key = blockKey(r);
  // 版・履歴の置き場は、サーバーの文（版の番号・指定の名前を含む）をそのまま出す
  // i18n-dynamic: mcp.accounts.tip.
  return ['version', 'history', 'profile'].includes(key) && r.blockMessage ? r.blockMessage : t(`mcp.accounts.tip.${key}`, { name: r.name });
}

export function ConnectorAccounts({ accounts, source, cwd, reload, run }: {
  accounts: ConnectorAccount[]; source: PluginsSource; cwd?: string; reload: () => Promise<unknown>;
  run: (action: () => Promise<string | void>) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<Set<string>>(new Set());
  // 押した直後の見た目（失敗したら読み直しで戻る）
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  const locked = accounts.some(r => lockReason(r));
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => { if (locked) ensureLockTips(); }, [locked]);

  const act = async (id: string, work: () => Promise<unknown>) => {
    if (busy.has(id)) return;
    setBusy(prev => new Set(prev).add(id));
    try {
      await run(async () => { await work(); });
    } finally {
      await reload().catch(() => {});
      if (mounted.current) {
        setBusy(prev => { const next = new Set(prev); next.delete(id); return next; });
        setOptimistic(prev => { const next = { ...prev }; delete next[id]; return next; });
      }
    }
  };
  const toggle = (r: ConnectorAccount) => {
    const on = !(optimistic[r.id] ?? r.enabled);
    setOptimistic(prev => ({ ...prev, [r.id]: on }));
    void act(r.id, () => source.request('invoke', { op: 'accounts.setConnectors', args: { id: r.id, enabled: on, ...(cwd ? { cwd } : {}) } }));
  };
  const refresh = (r: ConnectorAccount) => void act(r.id, () => source.request('invoke', { op: 'accounts.refreshConnectors', args: { id: r.id, ...(cwd ? { cwd } : {}) } }));

  return <div className="cx-block cx-acct-block">
    <div className="cx-sec"><span className="n">{t('mcp.accounts.group')}</span></div>
    <div className="cx-list" role="group" aria-label={t('mcp.accounts.group')}>
      {accounts.map(r => {
        const view = { ...r, enabled: optimistic[r.id] ?? r.enabled };
        const st = stateOf(view);
        const isBusy = busy.has(r.id);
        const reason = lockReason(view);
        const key = blockKey(view);
        const foldable = st === 'on' && Array.isArray(r.connectors) && r.connectors.length > 0;
        const isOpen = opened.has(r.id);
        const body = <>
          <span className="cx-ic" data-kind="connector" title={t('mcp.matrix.connector')}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18.5h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.6 4.5 4.5 0 0 0 7 18.5z" /></svg>
          </span>
          <span className="t">
            <span className="nl"><span className="nm">{r.name}</span></span>
            <span className="p">{statusText(view, isBusy)}</span>
            {Boolean(r.moved?.shared?.length) && <span className="p">{t('mcp.accounts.movedShared', { entries: r.moved!.shared!.join(', ') })}</span>}
            {Boolean(r.moved?.archived?.length) && <span className="p">{t('mcp.accounts.movedArchived', { entries: r.moved!.archived!.join(', ') })}</span>}
          </span>
        </>;
        let action: React.ReactNode = null;
        if (st === 'nologin' || (st === 'blocked' && ['login', 'ownDirLogin', 'keychainAuth'].includes(key))) {
          if (source.openAccount) {
            const label = st === 'nologin' ? t('mcp.accounts.login') : t('mcp.accounts.relogin');
            action = <Button className="btn lnk cx-act" aria-label={`${label}（${r.name}）`}
              onClick={() => source.openAccount!({ usageLogin: r.id })}>{label}</Button>;
          }
        } else if (st === 'on') {
          action = <Button className="btn cx-act" aria-label={t('mcp.accounts.reloadAria', { name: r.name })}
            aria-disabled={isBusy || r.reading ? 'true' : undefined}
            onClick={() => { if (!isBusy && !r.reading) refresh(r); }}>{t('mcp.accounts.reload')}</Button>;
        }
        const name = t('mcp.accounts.switchAria', { name: r.name });
        return <div key={r.id}>
          <div className={`cx-row acct${st === 'on' ? '' : ' off'}`} data-acct={r.id}>
            {foldable
              ? <Button className="cx-open" aria-expanded={isOpen}
                onClick={() => setOpened(prev => { const next = new Set(prev); if (!next.delete(r.id)) next.add(r.id); return next; })}>{body}</Button>
              : <span className="cx-open">{body}</span>}
            {action}
            {reason
              ? <Switch className="cx-acct-toggle" checked={Boolean(view.enabled)} aria-disabled="true" data-tip={reason} aria-label={`${name}（${reason}）`}><LockGlyph /></Switch>
              : <Switch className="cx-acct-toggle" checked={Boolean(view.enabled)} aria-busy={isBusy || undefined} aria-label={name} onClick={() => toggle(r)} />}
          </div>
          {foldable && isOpen && <div className="cx-peek cx-acct-peek" role="list" aria-label={t('mcp.accounts.peekAria', { name: r.name })}>
            {r.connectors!.map(connector => {
              const off = (r.needsAuth ?? []).includes(connector);
              return <div key={connector} className={`cx-peek-item${off ? ' off' : ''}`} role="listitem">
                <span className={`cx-dot ${off ? 'off' : 'on'}`} />
                <span className="nm">{connector}</span>
                <span className="st">{off ? t('mcp.accounts.item.needsAuth') : t('mcp.accounts.item.connected')}</span>
              </div>;
            })}
          </div>}
        </div>;
      })}
    </div>
  </div>;
}
