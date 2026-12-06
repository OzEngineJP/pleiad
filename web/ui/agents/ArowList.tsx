// エージェントの行（docs/design-system.md「エージェントの行」）。初回の案内・「使えるエージェントがありません」・送れなかった行が同じ部品を使う。
// 1 本目の道 = 本体（未インストール → 未ログイン → ログイン中）。状態を持つ SDK がある（st.sdk）エージェントだけ 2 本目の道 = SDK（未取得 → 取得しています… → 取得済み）。
// 段・操作の決め方は web/agent-row-core.mjs（DOM を持たない）。ここは、それを同じ見た目の行（web/agent-row.css の .arow .ar2）にする。
// 設定の接続先の面（web/ui/frame/settings/AgentConnections.tsx）とは別の見た目で、こちらは「選べる一覧」と「直す行」の形。
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { BackendMark } from '../composer/AgentCard';
import { t } from '../../i18n.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import { sdkFailedText, sdkFetchingText, sdkFolded } from '../../agent-row-core.mjs';

type Loose = Record<string, any>;

export type ArowPick = {
  /** 選べる行の id（並びの順。矢印で巡る） */
  ids: string[];
  selected: string;
  onSelect: (id: string) => void;
};

function St({ kind = '', wait = false, children }: { kind?: string; wait?: boolean; children?: ReactNode }) {
  return <span className={`st${kind ? ` ${kind}` : ''}`}>{wait && <RunningMark />}{children}</span>;
}

function BodyState({ body, remote }: { body: string; remote: boolean }) {
  switch (body) {
    case 'noinst': return <St kind="out">{t('settings.agents.notInstalled')}</St>;
    case 'waiting-install': return <St kind="wait" wait>{t('settings.agents.notInstalled')}</St>;
    case 'nologin': return <St kind="out">{remote ? t('remote.loginOnHostShort') : t('settings.agents.loggedOut')}</St>;
    case 'expired': return <St kind="fail">{t('settings.agents.expired')}</St>;
    case 'pending': return <St kind="wait" wait>{t('settings.agents.loginPending')}</St>;
    case 'unconfirmed': return <St kind="out">{t('settings.agents.unconfirmed')}</St>;
    case 'checkFailed': return <St kind="out">{t('settings.agents.checkFailed')}</St>;
    case 'ok': return <St>{t('settings.agents.stateOn')}</St>;
    default: return <St kind="out">{t('settings.agents.unconfirmed')}</St>;
  }
}

function SdkState({ model }: { model: Loose }) {
  const sdk = model.st.sdk;
  switch (model.sdk) {
    case 'none': return <St kind="out">{t('settings.agents.row.sdkNone')}</St>;
    case 'fetching': {
      const f = sdk.fetching;
      const text = sdkFetchingText(f);
      const pct = f.total ? Math.min(100, Math.round(((f.received ?? 0) / f.total) * 100)) : 0;
      return <>
        <St kind="fetching" wait>{text}</St>
        <span className={`bar mini${f.total ? '' : ' ind'}`} role="progressbar" aria-label={t('settings.agents.claudeSdk.progressLabel')}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: f.total ? `${pct}%` : '30%' }} /></span>
      </>;
    }
    case 'failed': return <St kind="fail">{`⚠ ${sdkFailedText(sdk.error)}`}</St>;
    case 'ready': return <St>{t('settings.agents.row.sdkReady')}</St>;
    default: return null;
  }
}

function Action({ action }: { action: Loose | null | undefined }) {
  if (!action) return null;
  const reopen = action.act === 'reopen';
  return <Button type="button" className={action.className} data-act={action.act} aria-label={action.aria}
    onClick={event => { event.stopPropagation(); action.run?.(); }}>
    {action.label}
    {reopen && <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>}
  </Button>;
}

/** SDK の行（名前・状態・操作・規約の 1 行）。要素の並びは 3 列の格子に直に入る。本体が残っていても取得は出せる（独立した道）。塗りは近い一歩だけ */
function SdkRows({ model }: { model: Loose }) {
  if (!model.sdk || sdkFolded(model.body, model.sdk)) return null;
  return <>
    <div className="ar2-m ar2-h ar2-sub" data-path="sdk">
      <span className="ar2-sn">Claude Agent SDK</span>
      <span className="arow-s"><SdkState model={model} /></span>
    </div>
    <div className="ar2-a ar2-sub-a"><Action action={model.sdkAction} /></div>
    {!model.remote && model.sdk === 'none' && <div className="ar2-w ar2-d">
      <a className="lnk q" href={model.termsUrl} target="_blank" rel="noreferrer">{t('settings.agents.claudeSdk.terms')}</a>
    </div>}
  </>;
}

function Arow({ model, desc, logo, flash, sdkOnly, pick, refOf }: {
  model: Loose; desc: boolean; logo: boolean; flash: boolean; sdkOnly: boolean;
  pick: { selected: boolean; onPick: () => void; onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void } | null;
  refOf: (node: HTMLDivElement | null) => void;
}) {
  const { agent, body, sdk, st, remote, copied } = model;
  const cls = `arow ar2${logo ? '' : ' nologo'}${flash ? ' flash' : ''}${pick?.selected ? ' sel' : ''}${pick ? ' pickable' : ''}`;
  const pickProps = pick ? {
    role: 'radio', 'aria-checked': pick.selected, tabIndex: pick.selected ? 0 : -1, 'data-pick': agent.id,
    onClick: pick.onPick, onKeyDown: pick.onKeyDown,
  } : {};
  const rowProps = { className: cls, 'data-row': agent.id, 'data-sig': `${body}/${sdk ?? ''}`, ref: refOf, ...pickProps };
  if (sdkOnly) return <div {...rowProps}><SdkRows model={model} /></div>;
  return <div {...rowProps}>
    {logo && <BackendMark id={agent.id} label={agent.label} />}
    <div className="ar2-m ar2-h">
      <span className="arow-n">{agent.label}</span>
      <span className="arow-s"><BodyState body={body} remote={remote} /></span>
    </div>
    <div className="ar2-a"><Action action={model.bodyAction} /></div>
    {desc && agent.description && <div className="ar2-w ar2-d">{agent.description}</div>}
    {!remote && body === 'waiting-install' && agent.installCommand && <div className="ar2-w">
      <div className="ar2-cmd">
        <code>{agent.installCommand}</code>
        <Button type="button" className="btn" data-act="copy" onClick={event => { event.stopPropagation(); model.copyInstall?.(); }}>
          {copied ? t('settings.agents.commandCopied') : t('settings.agents.copyCommand')}
        </Button>
      </div>
    </div>}
    <SdkRows model={model} />
  </div>;
}

/**
 * 行の一覧（行だけを並べる。入れ物の枠・role は呼ぶ側の要素が持つ）。
 * 前に描いたときと段が変わった行だけ flash を付ける（ほかは動かさない）。居た場所へ焦点が残るのは、行を作り直さないから。
 * pick を渡すと radiogroup の行になる（使える行だけが選べる。矢印で選び、Tab では群ごと飛ばす: 選択中の行だけ tabindex=0）
 */
export function ArowList({ agents, kit, desc = false, logo = true, sdkOnly = false, pick = null, near: nearOverride }: {
  agents: Loose[]; kit: Loose; desc?: boolean; logo?: boolean; sdkOnly?: boolean; pick?: ArowPick | null; near?: Loose | null;
}) {
  const near = nearOverride === undefined ? kit.plan(agents).near : nearOverride;
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const before = useRef(new Map<string, string>());
  const models = agents.map(agent => ({ ...kit.model(agent, { near, sdkOnly }), copyInstall: () => kit.on.copy(agent) }));
  const flashes = new Set(models.filter(m => before.current.has(m.agent.id) && before.current.get(m.agent.id) !== `${m.body}/${m.sdk ?? ''}`).map(m => m.agent.id));
  useLayoutEffect(() => { before.current = new Map(models.map(m => [m.agent.id, `${m.body}/${m.sdk ?? ''}`])); });

  function keyDown(id: string, event: KeyboardEvent<HTMLDivElement>) {
    if (!pick || event.target !== event.currentTarget || isComposingKey(event.nativeEvent)) return;
    if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); pick.onSelect(id); return; }
    const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as Record<string, number>)[event.key];
    if (!step || pick.ids.length < 2) return;
    event.preventDefault();
    const at = pick.ids.indexOf(pick.selected);
    const next = pick.ids[(Math.max(at, 0) + step + pick.ids.length) % pick.ids.length];
    pick.onSelect(next);
    nodes.current.get(next)?.focus();
  }

  return <>{models.map(model => {
    const id = model.agent.id as string;
    const pickable = Boolean(pick?.ids.includes(id));
    return <Arow key={id} model={model} desc={desc} logo={logo} sdkOnly={sdkOnly} flash={flashes.has(id)}
      pick={pick && pickable ? { selected: pick.selected === id, onPick: () => pick.onSelect(id), onKeyDown: event => keyDown(id, event) } : null}
      refOf={node => { if (node) nodes.current.set(id, node); else nodes.current.delete(id); }} />;
  })}</>;
}
