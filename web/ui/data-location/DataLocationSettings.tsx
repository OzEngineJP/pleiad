import { useEffect, useState, useSyncExternalStore } from 'react';
import { t } from '../../i18n.mjs';
import { moreIcon, trashIcon, undoIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { Glyph } from '../components/Glyph';
import { Menu, type MenuItem } from '../components/Menu';
import { SettingRow } from '../patterns/SettingRow';
import { SettingSection } from '../patterns/SettingSection';
import { shortDate } from '../patterns/shortDate';
import { WarnMark } from '../patterns/WarnMark';
import type { DataLocation } from './location';
import { choiceOf, settingsFor, type Account, type DataLocationState, type LeftRow, type SettingsView } from './model';
import { CheckButton, dayText, Details, nameInText, PlaceIcon, placeName, sizeText, spaced } from './parts';
import './data-location.css';

export function FirstLocation({ location }: { location: DataLocation }) {
  const { state } = useSyncExternalStore(location.subscribe, location.getSnapshot);
  if (!state || state.device !== 'pc') return null;
  const { current } = state;
  return <div role="group" aria-label={t('dataLocation.title')}>
    <div className="onboarding-cwd-label">{t('dataLocation.title')}</div>
    <div className="onboarding-cwd-row">
      <PlaceIcon place={current} />
      <span className="onboarding-cwd-path">{placeName(current)}</span>
      <Button className="btn" onClick={() => location.show({ type: 'choose', choice: choiceOf(current.kind), go: false })}>{t('dataLocation.action.change')}</Button>
    </div>
  </div>;
}

/** 設定 ›「データの保存先」の中身。見出しは設定の枠が出す */
export function DataLocationSettings({ location }: { location: DataLocation }) {
  useEffect(() => location.watchSettings?.(), [location]);
  const { state } = useSyncExternalStore(location.subscribe, location.getSnapshot);
  if (!state) return <Loading />;
  const view = settingsFor(state);
  return <>
    <SettingSection><CurrentRow location={location} state={state} view={view} /></SettingSection>
    {view.left.length > 0 && <SettingSection title={t('dataLocation.row.left')}
      actions={view.merge && <Button className="btn" onClick={location.merge}>{t('dataLocation.action.merge')}</Button>}>
      {view.left.map(row => <LeftDataRow key={row.data.id} row={row} account={state.account} location={location} />)}
    </SettingSection>}
    {view.previous && <PreviousRow previous={view.previous} account={state.account} location={location} />}
  </>;
}

function CurrentRow({ location, state, view }: { location: DataLocation; state: DataLocationState; view: SettingsView }) {
  const { account, current } = state;
  const browser = state.device === 'browser';
  const description = view.down ? <><WarnMark />{t('dataLocation.row.down')}</> : <Details parts={view.plan === 'grace' ? [
    account.paymentFailed ? t('dataLocation.notice.paymentFailed') : !browser && (account.endsAt ? t('dataLocation.row.planEnded', { date: dayText(account.endsAt) }) : t('dataLocation.row.planOver')),
    account.readableUntil && (browser ? t('plusEntrance.grace', { date: dayText(account.readableUntil) })
      : t('dataLocation.row.movableUntil', { date: dayText(account.readableUntil) })),
  ] : [browser ? account.paymentFailed && t('dataLocation.notice.paymentFailed') : sizeText(current.contents), view.plan === 'ends' && t('dataLocation.row.planEnds', { date: dayText(account.endsAt) })]} />;
  return <>
    <SettingRow unlisted item="dataLocation" strong={view.down} icon={<PlaceIcon place={current} />} label={placeName(current)} description={description}>
      {browser ? null : view.down ? <CheckButton location={location} state={state} />
        : <Button className="btn btn-quiet" onClick={() => location.show({ type: 'choose', choice: choiceOf(current.kind), go: false })}>{t('dataLocation.action.change')}</Button>}
    </SettingRow>
    {view.reconnect && <SettingRow item="dataLocation" unlisted icon={<Glyph markup={undoIcon} />} label={t('dataLocation.row.rebuilt')} description={t('dataLocation.row.rebuiltHint')}>
      <Button className="btn" onClick={() => location.show({ type: 'reconnect', go: false })}>{t('dataLocation.action.reconnect')}</Button>
    </SettingRow>}
  </>;
}

/** まだ追加できない・消せない理由 */
function lockText(lock: LeftRow['lock']) {
  switch (lock) {
    case 'account-stopped': return t('dataLocation.row.accountStopped');
    case 'login-expired': return t('dataLocation.row.loginExpired');
    case 'plan-ended': return t('dataLocation.row.planOver');
    case 'offline': return t('dataLocation.row.offline');
    case null: return null;
  }
}
/** つながるほかの PC には「オンライン」と出す */
const statusOf = ({ data, lock }: LeftRow) => lockText(lock) ?? (data.kind === 'pc' || data.kind === 'server' ? t('dataLocation.row.online') : null);

function LeftDataRow({ row, account, location }: { row: LeftRow; account: Account; location: DataLocation }) {
  const { data, plan, action } = row, { actions } = location, name = nameInText(data);
  return <SettingRow unlisted item="dataLocation" icon={<PlaceIcon place={data} />} label={placeName(data)} description={<Details parts={[
    !data.unknown && sizeText(data.contents), data.stoppedBots > 0 && t('dataLocation.row.botsStopped'),
    plan === 'grace' && account.readableUntil ? t('dataLocation.row.movableUntil', { date: dayText(account.readableUntil) }) : plan === 'ends' && t('dataLocation.row.planEnds', { date: dayText(account.endsAt) }),
    statusOf(row),
  ]} />}>
    {action === 'add' && <Button className="btn btn-quiet" aria-label={spaced(t('dataLocation.action.addNamed', { name }))}
      onClick={() => location.show({ type: 'add', id: data.id })}>{t('dataLocation.action.add')}</Button>}
    {action === 'remove' && <Button className="btn" aria-label={spaced(t('dataLocation.action.removeNamed', { name }))}
      onClick={() => location.show({ type: 'remove', id: data.id })}>{t('dataLocation.action.remove')}</Button>}
    {action === 'login' && <Button className="btn" onClick={() => actions.login({ ask: true })}>{t('dataLocation.action.login')}</Button>}
    {action === 'support' && <Button className="btn" onClick={() => actions.openLink('support')}>{t('dataLocation.action.support')}</Button>}
    {action === 'resume' && <Button className="btn" onClick={() => actions.openLink('resume')}>{t('dataLocation.action.resume')}</Button>}
  </SettingRow>;
}

function PreviousRow({ previous, account, location }: { previous: NonNullable<SettingsView['previous']>; account: Account; location: DataLocation }) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const { data, plan, canRestore, lock } = previous, label = t('dataLocation.row.previousMenu');
  const restore = () => location.show({ type: 'choose', choice: choiceOf(data.kind), go: true });
  const remove = () => location.show({ type: 'delete-previous' });
  const items: MenuItem[] = [
    ...(canRestore ? [{ label: t('dataLocation.action.switchBack'), icon: undoIcon, onClick: restore }] : []),
    { label: t('dataLocation.action.delete'), icon: trashIcon, danger: true, disabled: lock !== null, note: lockText(lock) ?? undefined, onClick: remove },
  ];
  return <SettingSection title={t('dataLocation.row.previous')}>
    <SettingRow unlisted item="dataLocation" icon={<PlaceIcon place={data} />} label={placeName(data)} description={<Details parts={[
      sizeText(data.contents),
      plan === 'active' ? t('dataLocation.row.subscribed') : plan === 'ends' ? t('dataLocation.row.planEnds', { date: dayText(account.endsAt) })
        : plan === 'grace' && account.readableUntil && t('dataLocation.row.keptUntil', { date: shortDate(account.readableUntil) }),
      lockText(lock),
    ]} />}>
      {/* 幅が足りる画面では行に並べ、狭い画面では ⋮ のメニューにまとめる（出し分けは data-location.css） */}
      <span className="dl-previous-acts">
        {canRestore && <Button className="btn" onClick={restore}>{t('dataLocation.action.switchBack')}</Button>}
        <Button className="btn danger" disabled={lock !== null} onClick={remove}>{t('dataLocation.action.delete')}</Button>
      </span>
      <Button className="btn btn-icon dl-previous-menu" aria-haspopup="menu" aria-expanded={Boolean(trigger)} aria-label={label} title={label}
        onClick={event => setTrigger(event.currentTarget)}><Glyph markup={moreIcon} /></Button>
      {trigger && <Menu label={label} items={items} anchor={{ x: 0, y: 0, beside: trigger }} opener={trigger} onClose={() => setTrigger(null)} />}
    </SettingRow>
  </SettingSection>;
}

/** 保存先が分かるまでの骨組み。絵・名前・件数・［変更］を、本物の行と同じ位置と大きさで置く */
function Loading() {
  const bar = (name: string) => <span className={`history-line dl-bar ${name}`} aria-hidden="true" />;
  const row = <SettingRow unlisted item="dataLocation" icon={bar('dl-bar-icon')} label={bar('dl-bar-name')} description={bar('dl-bar-size')}>
    <Button className="btn btn-quiet" disabled>{t('dataLocation.action.change')}</Button>
  </SettingRow>;
  // すぐに届く時は骨組みを見せない。その間も行の高さは取っておき、下の設定を動かさない
  return <section className="hs-section">
    <DelayedWait label={t('pending.loading')} fallback={<div className="dl-unseen">{row}</div>}>{row}</DelayedWait>
  </section>;
}
