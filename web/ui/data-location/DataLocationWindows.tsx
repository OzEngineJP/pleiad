import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode, type RefObject } from 'react';
import { fmt, t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Dialog, DialogClose } from '../components/Dialog';
import { Input, Radio } from '../components/Input';
import { RemoteSpinner } from '../components/RemoteSpinner';
import { ConfirmDialog } from '../patterns/ConfirmDialog';
import type { DataLocation } from './location';
import { windowFor, type Account, type ChooseView, type Contents, type Move, type MovePlan, type Place, type ServerProblem, type Stay, type WindowView } from './model';
import { ContentIcon, dayText, nameInText, PlaceIcon, placeName, sizeText, spaced } from './parts';
import '../workspace-pages/pages.css';
import './data-location.css';

/** データの保存先の窓。出すのは 1 つだけで、段が進んでも同じ窓の中身が替わる */
export function DataLocationWindows({ location }: { location: DataLocation }) {
  const { state, open, logout } = useSyncExternalStore(location.subscribe, location.getSnapshot);
  /** 閉じた回数。閉じた後に次の窓（聞く窓など）があれば、新しい窓として開き直す */
  const [round, setRound] = useState(0);
  if (logout) return <ConfirmDialog title={t('settings.plus.signOut')} confirmLabel={t('settings.plus.signOut')}
    message={t('settings.plus.logoutRunning', { count: logout.running })}
    onClose={() => logout.answer(false)} onConfirm={() => logout.answer(true)} />;
  const view = state && windowFor(state, open);
  if (!state || !view) return null;
  const { actions, show } = location;
  const closing = (work: () => void) => () => { setRound(count => count + 1); work(); };
  const dismiss = closing(() => show(null)), decline = closing(() => actions.decline());

  switch (view.type) {
    case 'remove': {
      const name = nameInText(view.data);
      return <ConfirmDialog key={round} title={spaced(t('dataLocation.action.removeNamed', { name }))} message={spaced(t('dataLocation.remove.message', { name }))}
        confirmLabel={t('dataLocation.action.remove')} onConfirm={() => { dismiss(); actions.removeLeft(view.data.id); }} onClose={dismiss} />;
    }
    case 'delete-previous':
      return <ConfirmDialog key={round} title={t('dataLocation.deletePrevious.title')} danger
        message={spaced(t('dataLocation.deletePrevious.message', { place: nameInText(view.data) }))}
        confirmLabel={t('dataLocation.action.delete')} onConfirm={() => { dismiss(); actions.deletePrevious(); }} onClose={dismiss} />;
    case 'reconnect': return <ReconnectWindow key={round} view={view} location={location} onClose={dismiss} />;
    case 'login': {
      const cancel = () => { actions.cancelLogin(); show(null); };
      return <Window key={round} step="login" title={t('dataLocation.login.title')} onClose={closing(cancel)}>
        <Waiting>{t('dataLocation.login.waiting')}</Waiting>
        {view.back && <Foot><Button className="btn" onClick={() => { actions.cancelLogin(); show({ type: 'choose', choice: 'plus', go: false }); }}>{t('dataLocation.action.back')}</Button></Foot>}
      </Window>;
    }
    case 'choose': return <Window key={round} step="choose" title={t('dataLocation.title')} onClose={dismiss}><ChooseBody view={view} location={location} /></Window>;
    case 'confirm': {
      const { plan, back } = view, asking = plan.asked && !open;
      const { title, sub } = confirmHead(plan);
      return <Window key={round} step="confirm" title={title} sub={sub} onClose={asking ? decline : dismiss} dismissOutside={!asking}>
        <ConfirmBody plan={plan} account={state.account} location={location}
          no={plan.asked ? <Button className="btn" onClick={asking ? decline : dismiss}>{keepLabel(plan)}</Button>
            : back && <Button className="btn" onClick={() => show(open?.type === 'choose' ? { ...open, go: false } : null)}>{t('dataLocation.action.back')}</Button>} />
      </Window>;
    }
    case 'restore':
      return <Window key={round} step="restore" title={t('dataLocation.restore.title')} sub={view.place.name} onClose={decline} dismissOutside={false}>
        <RestoreBody contents={view.contents} />
        <Foot><Button className="btn btn-primary" onClick={() => actions.start({ kind: 'restore', from: 'current', to: 'server' })}>{t('dataLocation.restore.start')}</Button></Foot>
      </Window>;
    case 'moving': {
      // 旧ホストの this-pc は移行を始めた側から見た名前。
      const move: Move = view.move.startedOn !== undefined && view.move.to.kind === 'this-pc'
        ? { ...view.move, to: { kind: 'pc', name: view.move.startedOn } } : view.move;
      const close = closing(() => actions.closeMove());
      const host = move.status === 'running' ? move.startedOn : undefined;
      const watch = closing(() => { if (host !== undefined) show({ type: 'watch', host }); });
      if (host !== undefined && open?.type === 'cancel-move') return <ConfirmDialog key={round}
        title={t('dataLocation.progress.cancelTitle')} message={t('dataLocation.progress.cancelMessage')}
        confirmLabel={t('dataLocation.progress.cancel')} onClose={dismiss}
        onConfirm={() => { watch(); actions.cancelMove(); }} />;
      return <Window key={round} step={move.status} title={move.status === 'done' ? doneTitle(move) : movingTitle(move)} onClose={host !== undefined ? watch : move.status === 'running' ? undefined : close}>
        {move.status === 'running' ? <Waiting>{move.kind === 'restore' ? t('dataLocation.progress.restoring') : t('dataLocation.progress.moving')}</Waiting>
          : move.status === 'failed' ? <Foot problem={failureText(move)}><Button className="btn btn-primary" onClick={() => actions.retry()}>{t('dataLocation.action.again')}</Button></Foot>
            : <DoneBody move={move} onClose={close} />}
        {host !== undefined && <Foot><Button className="btn" onClick={() => show({ type: 'cancel-move', host })}>{t('dataLocation.progress.cancel')}</Button></Foot>}
      </Window>;
    }
  }
}

// ---- 窓の枠 ---------------------------------------------------------------------------------

function Window({ step, title, sub, onClose, dismissOutside, children }: { step: string; title: string; sub?: string; onClose?: () => void; dismissOutside?: boolean; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  // 段が進んで、押したボタンが無くなったら、窓の中に焦点を戻す
  useEffect(() => {
    const node = body.current;
    if (node && !node.contains(node.ownerDocument.activeElement)) node.focus();
  }, [step]);
  return <Dialog label={title} className={`wp-sharing wp-move-dialog dl-window${step === 'login' ? ' dl-login' : ''}`} onClose={onClose} dismissOutside={dismissOutside}>
    <div ref={body} className="dl-window-body" tabIndex={-1}>
      <header className="wp-sharing-head"><div><h2>{title}</h2>{sub && <p className="wp-sharing-sub">{sub}</p>}</div>{onClose && <DialogClose onClose={onClose} />}</header>
      {children}
    </div>
  </Dialog>;
}

/** 窓の下: 注記、進めない理由、ボタン。どの段でも同じ位置 */
function Foot({ notes, problem, children }: { notes?: ReactNode; problem?: string | null; children: ReactNode }) {
  return <div className="dl-foot">
    {notes}
    {problem && <p className="confirm-dialog-error" role="alert">{problem}</p>}
    <div className="wp-sharing-actions">{children}</div>
  </div>;
}

function Waiting({ children }: { children: string }) {
  return <p className="rm-wait dl-wait" role="status"><RemoteSpinner /><span>{children}</span></p>;
}

function Line({ icon, label, hint, value }: { icon: ReactNode; label: string; hint?: string; value?: string }) {
  return <div className="wp-move-line"><span className="dl-line-icon">{icon}</span><span>{label}{hint && <small>{hint}</small>}</span>{value && <strong>{value}</strong>}</div>;
}
function Column({ title, className = '', children }: { title: string; className?: string; children: ReactNode }) {
  return <section className={`wp-move-section ${className}`}><h3>{title}</h3><div>{children}</div></section>;
}

const contentLabel = (name: keyof Contents) => ({
  sessions: t('dataLocation.contents.sessions'), channels: t('dataLocation.contents.channels'), bots: t('dataLocation.contents.bots'), pages: t('dataLocation.contents.pages'),
})[name];
/** 件数の行。0 件の種類は出さない */
function ContentLines({ contents, names }: { contents: Contents; names: (keyof Contents)[] }) {
  return names.filter(name => contents[name] > 0)
    .map(name => <Line key={name} icon={<ContentIcon name={name} />} label={contentLabel(name)} value={fmt.number(contents[name])} />);
}

// ---- 選ぶ -----------------------------------------------------------------------------------

function ServerFields({ server, onChange, disabled, first }: { server: { url: string; code: string }; onChange: (server: { url: string; code: string }) => void; disabled: boolean; first?: RefObject<HTMLInputElement | null> }) {
  return <>
    <label className="confirm-dialog-field"><span>{t('dataLocation.choose.serverUrl')}</span>
      <Input ref={first} type="url" value={server.url} disabled={disabled} autoComplete="off" spellCheck={false} onChange={event => onChange({ ...server, url: event.currentTarget.value })} /></label>
    <label className="confirm-dialog-field"><span>{t('dataLocation.choose.serverCode')}</span>
      <Input value={server.code} disabled={disabled} autoComplete="off" spellCheck={false} onChange={event => onChange({ ...server, code: event.currentTarget.value })} /></label>
  </>;
}
const filled = ({ url, code }: { url: string; code: string }) => Boolean(url.trim() && code.trim());

function problemText(problem: ChooseView['problem']) {
  switch (problem?.kind) {
    case 'unreachable': return t('dataLocation.choose.unreachable');
    case 'outdated': return t('dataLocation.choose.outdated', { version: problem.requiredVersion });
    case 'account-stopped': return t('dataLocation.choose.accountStopped');
    case 'plan-none': return t('dataLocation.choose.planNone');
    case 'plan-ended': return t('dataLocation.choose.planEnded');
    default: return null;
  }
}

function optionText({ choice, place, inUse }: ChooseView['options'][number]) {
  switch (choice) {
    case 'plus': return { name: placeName(place), hint: t('dataLocation.choose.plusHint') };
    case 'server': return { name: t('dataLocation.place.server'), hint: inUse ? place.name : t('dataLocation.choose.serverHint') };
    case 'pc': return { name: placeName(place), hint: t('dataLocation.choose.pcHint', { place: nameInText(place) }) };
  }
}

function ChooseBody({ view, location }: { view: ChooseView; location: DataLocation }) {
  const { actions, show } = location, { choice, next, options } = view;
  const [server, setServer] = useState({ url: '', code: '' });
  const radioName = useId();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (next === 'support' || next === 'subscribe' || next === 'resume') { actions.openLink(next); return; }
    show({ type: 'choose', choice, go: true });
    if (next === 'login') actions.login({ ask: false });
    if (next === 'connect' || next === 'retry') actions.connectServer({ url: server.url.trim(), code: server.code.trim() });
  }
  const label = {
    next: t('dataLocation.action.next'), 'in-use': t('dataLocation.action.next'), login: t('dataLocation.action.login'), connect: t('dataLocation.action.connect'),
    connecting: t('dataLocation.action.connecting'), retry: t('dataLocation.action.retry'), support: t('dataLocation.action.support'),
    subscribe: t('dataLocation.action.subscribe'), resume: t('dataLocation.action.resume'),
  }[next];
  return <form onSubmit={submit}>
    <div className="rm-opts" role="radiogroup" aria-label={t('dataLocation.title')}>
      {options.map(option => {
        const { name, hint } = optionText(option);
        return <div key={option.choice}>
          <label className="rm-row rm-opt">
            <Radio name={radioName} checked={option.choice === choice} onChange={() => show({ type: 'choose', choice: option.choice, go: false })} />
            <span className="rm-rd" /><span className="rm-rt"><span className="rm-nm">{name}</span><span className="rm-sub">{hint}</span></span>
            {option.inUse && <span className="rm-end">{t('dataLocation.choose.inUse')}</span>}
          </label>
          {option.choice === 'server' && view.form && <div className="confirm-dialog-form dl-server-form">
            <ServerFields server={server} onChange={setServer} disabled={next === 'connecting'} />
          </div>}
        </div>;
      })}
    </div>
    <Foot problem={problemText(view.problem)}>
      <Button type="submit" className="btn btn-primary" disabled={next === 'in-use' || next === 'connecting' || (view.form && !filled(server))}>{label}</Button>
    </Foot>
  </form>;
}

function ReconnectWindow({ view, location, onClose }: { view: Extract<WindowView, { type: 'reconnect' }>; location: DataLocation; onClose: () => void }) {
  const [server, setServer] = useState({ url: '', code: '' });
  const first = useRef<HTMLInputElement>(null);
  const { connecting } = view, problem: ServerProblem | null = view.problem;
  return <ConfirmDialog title={t('dataLocation.reconnect.title')} onClose={onClose} initialFocus={first} error={problemText(problem)}
    confirmLabel={connecting ? t('dataLocation.action.connecting') : problem ? t('dataLocation.action.retry') : t('dataLocation.action.connect')}
    confirmDisabled={connecting || !filled(server)}
    onConfirm={() => { location.show({ type: 'reconnect', go: true }); location.actions.connectServer({ url: server.url.trim(), code: server.code.trim() }); }}>
    <ServerFields server={server} onChange={setServer} disabled={connecting} first={first} />
  </ConfirmDialog>;
}

// ---- 確かめる --------------------------------------------------------------------------------

/** 聞く窓では、自分のサーバーをアドレスではなく「自分のサーバー」と呼ぶ */
const askedFrom = ({ from }: MovePlan) => from.kind === 'server' ? t('dataLocation.place.serverInText') : nameInText(from);

function confirmHead(plan: MovePlan): { title: string; sub?: string } {
  const { asked, from, request: { kind } } = plan, to = nameInText(plan.to);
  if (kind === 'merge') return { title: t('dataLocation.confirm.merge'), sub: spaced(t('dataLocation.confirm.mergeInto', { to: plan.to.kind === 'server' ? t('dataLocation.place.serverInText') : to })) };
  if (asked) {
    const names = { from: askedFrom(plan), to };
    return { title: spaced(kind === 'add' ? t('dataLocation.confirm.askAdd', names) : t('dataLocation.confirm.askMove', names)) };
  }
  return {
    title: spaced(kind === 'add' ? t('dataLocation.confirm.add', { to }) : t('dataLocation.confirm.move', { to })),
    sub: spaced(t('dataLocation.confirm.from', { from: nameInText(from) })),
  };
}

/** 断るボタン。どちらを選んでも行き先が開く時（この PC から追加・まとめる）は「あとで」 */
function keepLabel(plan: MovePlan) {
  const { from, request: { kind } } = plan;
  return kind === 'merge' || (kind === 'add' && from.kind === 'this-pc') ? t('dataLocation.action.later') : spaced(t('dataLocation.confirm.keep', { from: askedFrom(plan) }));
}

function StayLine({ stay, merging }: { stay: Stay; merging: boolean }) {
  switch (stay.kind) {
    case 'chat': return <Line icon={<ContentIcon name="sessions" />} label={t('dataLocation.confirm.chat')} hint={stay.host ? spaced(t('dataLocation.confirm.chatHost', { host: nameInText(stay.host) }))
      : merging ? t('dataLocation.confirm.chatPcs') : t('dataLocation.confirm.chatHosts')} />;
    case 'other-hosts': return <Line icon={<ContentIcon name="sessions" />} label={stay.count === null ? t('dataLocation.confirm.otherHostsUnknown') : t('dataLocation.confirm.otherHosts', { count: stay.count })} hint={t('dataLocation.confirm.otherHostsHint')} value={t('dataLocation.confirm.otherHostsEffect')} />;
    case 'cloud': return <Line icon={<ContentIcon name="cloud" />} label={t('dataLocation.confirm.cloud', { count: stay.count })} value={t('dataLocation.confirm.cloudEffect')} />;
    case 'offline': return <Line icon={<PlaceIcon place={stay.place} />} label={stay.count === undefined ? placeName(stay.place) : spaced(t('dataLocation.confirm.offline', { name: placeName(stay.place), count: stay.count }))} hint={t('dataLocation.row.offline')} />;
    case 'pc-settings': return <Line icon={<ContentIcon name="settings" />} label={spaced(t('dataLocation.confirm.settings', { name: placeName(stay.place) }))} value={t('dataLocation.confirm.settingsEffect')} />;
  }
}

function PlanNotes({ plan, account, location }: { plan: MovePlan; account: Account; location: DataLocation }) {
  const { note, stoppingBots } = plan;
  return <>
    {stoppingBots > 0 && <p className="wp-sharing-note">{t('dataLocation.confirm.botsStop', { count: stoppingBots })}</p>}
    {note && <p className="wp-sharing-note">
      {note === 'plan-continues' ? t('dataLocation.confirm.planContinues')
        : note === 'plan-ended' ? !account.paymentFailed && account.endsAt && account.readableUntil
          ? t('dataLocation.confirm.planEnded', { ended: dayText(account.endsAt), until: dayText(account.readableUntil) })
          : account.readableUntil ? t('dataLocation.row.movableUntil', { date: dayText(account.readableUntil) })
            : account.paymentFailed ? t('dataLocation.notice.paymentFailed') : t('dataLocation.row.planOver')
          : <>{t('dataLocation.confirm.storedOnPlus')}{' '}<Button className="dl-link" onClick={() => location.actions.openLink('privacy')}>{t('dataLocation.confirm.privacy')}</Button></>}
    </p>}
  </>;
}

function ConfirmBody({ plan, account, location, no }: { plan: MovePlan; account: Account; location: DataLocation; no: ReactNode }) {
  const { actions } = location, { request, requiredVersion, sources, stays } = plan, merging = request.kind === 'merge';
  useEffect(() => {
    if (request.from === 'current' && request.to === 'this-pc') return location.watchReturn?.();
  }, [location, request.from, request.to]);
  return <>
    <div className={merging ? 'dl-columns dl-columns-even' : 'dl-columns'}>
      {merging ? <Column title={t('dataLocation.confirm.sources')}>
        {sources.map(source => <Line key={`${source.kind}:${source.name}`} icon={<PlaceIcon place={source} />} label={placeName(source)} value={sizeText(source.contents)} />)}
      </Column> : <Column title={t('dataLocation.confirm.moves')} className="dl-moves"><ContentLines contents={plan.moves} names={['sessions', 'channels', 'bots', 'pages']} /></Column>}
      {stays.length > 0 && <Column title={t('dataLocation.confirm.stays')}>
        {stays.map((stay, index) => <StayLine key={index} stay={stay} merging={merging} />)}
      </Column>}
    </div>
    <Foot notes={<PlanNotes plan={plan} account={account} location={location} />} problem={requiredVersion && t('dataLocation.confirm.outdated', { version: requiredVersion })}>
      {no}
      {requiredVersion ? <Button className="btn btn-primary" onClick={() => actions.check()}>{t('dataLocation.action.retry')}</Button>
        : <Button className="btn btn-primary" onClick={() => actions.start(request)}>
          {merging ? t('dataLocation.action.merge') : request.kind === 'add' ? t('dataLocation.action.add') : t('dataLocation.action.move')}
        </Button>}
    </Foot>
  </>;
}

function RestoreBody({ contents }: { contents: Contents }) {
  return <div className="dl-columns">
    <Column title={t('dataLocation.restore.moves')} className="dl-moves"><ContentLines contents={contents} names={['sessions', 'channels', 'bots']} /></Column>
    <Column title={t('dataLocation.restore.stays')}><Line icon={<ContentIcon name="pages" />} label={t('dataLocation.contents.pages')} hint={t('dataLocation.restore.pagesHint')} /></Column>
  </div>;
}

// ---- 進んでいる移行 ---------------------------------------------------------------------------

function movingTitle({ kind, startedOn, to }: Move) {
  if (kind === 'restore') return t('dataLocation.restore.title');
  if (kind === 'merge') return t('dataLocation.confirm.merge');
  const names = { to: nameInText(to) };
  if (startedOn) return spaced(t('dataLocation.progress.startedOn', { ...names, name: startedOn }));
  return spaced(kind === 'add' ? t('dataLocation.confirm.add', names) : t('dataLocation.confirm.move', names));
}
function doneTitle({ kind, to }: Move) {
  if (kind === 'restore') return t('dataLocation.progress.restored');
  if (kind === 'merge') return t('dataLocation.progress.merged');
  return spaced(kind === 'add' ? t('dataLocation.progress.added', { to: nameInText(to) }) : t('dataLocation.progress.moved', { to: nameInText(to) }));
}
/** つながらない相手は、この PC に戻す時だけ移す元、ほかは行き先 */
function failureText({ failure, from, kind, to }: Move) {
  const place: Place = to.kind === 'this-pc' ? from : to;
  if (failure === 'unreachable') return spaced(t('dataLocation.progress.unreachable', { place: nameInText(place) }));
  if (kind === 'restore') return t('dataLocation.progress.restoreFailed');
  // この PC には上限が無い。この PC へ戻す時に元が一杯なら、理由を言わない
  if (failure === 'full' && to.kind !== 'this-pc') return spaced(t('dataLocation.progress.full', { place: nameInText(to) }));
  return t('dataLocation.progress.failed');
}

function DoneBody({ move, onClose }: { move: Move; onClose: () => void }) {
  return <Foot notes={move.renamedBots?.map(bot => <p key={bot.to} className="wp-sharing-note">{t('dataLocation.progress.renamed', bot)}</p>)}>
    <Button className="btn btn-primary" onClick={onClose}>{t('dataLocation.action.done')}</Button>
  </Foot>;
}
