import { PlusEntranceLayer } from '../frame/PlusEntrance';
import { useSyncExternalStore, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { CloseIcon } from '../frame/icons';
import type { DataLocation } from './location';
import { coveredByEntrance, daysUntil, noticeFor, windowFor, type DataLocationState, type NoticeKind } from './model';
import { CheckButton, dayText, nameInText, spaced } from './parts';
import './data-location.css';

/** 画面の隅の知らせ。1 つだけ出し、窓が開いている間は出さない */
export function DataLocationNotice({ location }: { location: DataLocation }) {
  const { state, open, logout } = useSyncExternalStore(location.subscribe, location.getSnapshot);
  const kind = state && !logout && !windowFor(state, open) ? noticeFor(state) : null;
  if (state?.openPc && state.pc) return <Entrance state={state} location={location} />;
  if (state && !logout && coveredByEntrance(state)) return <Entrance state={state} location={location} />;
  if (!state || !kind) return null;
  const { text, note, buttons } = contentOf(kind, state, location);
  const dismiss = kind === 'split' || kind === 'left' ? () => location.actions.dismissNotice(kind) : null;
  return <div className="update-notice dl-notice">
    <div className={dismiss ? 'update-line dl-notice-line' : 'update-line'}>
      <span role="status" aria-live="polite">{text}{note && <span className="dl-nowrap">{note}</span>}</span>
    </div>
    {buttons}
    {dismiss && <Button className="btn btn-icon dialog-close dialog-close-corner" aria-label={t('dataLocation.action.dismiss')} title={t('dataLocation.action.dismiss')} onClick={dismiss}>
      <CloseIcon />
    </Button>}
  </div>;
}

function Entrance({ state, location }: { state: DataLocationState; location: DataLocation }) {
  const { actions } = location;
  const pc = state.openPc && state.pc?.name;
  const stopped = state.account.login === 'stopped';
  const ended = !pc && state.account.login === 'in';
  return <PlusEntranceLayer>
    <section className="plus-entrance-panel">
      <h1>Pleiad</h1>
      <p role="status">{pc ? t('plusEntrance.onPc', { pc }) : stopped ? t('plusEntrance.stopped') : ended ? t('dataLocation.choose.planEnded') : t('plusEntrance.login')}</p>
      {ended && <p className="plus-entrance-sub">{t('plusEntrance.continue')}</p>}
      <div className="plus-entrance-actions">
        {pc ? <Button className="btn btn-primary" onClick={state.openPc}>{t('plusEntrance.openPc', { pc })}</Button> : stopped ? <>
          <Button className="btn btn-primary" onClick={() => actions.openLink('support')}>{t('dataLocation.action.support')}</Button>
          <Button className="btn" onClick={() => actions.login({ ask: true })}>{t('plusEntrance.other')}</Button>
        </> : ended
          ? <Button className="btn btn-primary" onClick={() => actions.openLink('resume')}>{t('plusEntrance.resume')}</Button>
          : <Button className="btn btn-primary" onClick={() => actions.login({ ask: true })}>{t('plusEntrance.loginButton')}</Button>}
        {state.device === 'pc' && <Button className="btn" onClick={actions.startHere}>{t('plusEntrance.startHere')}</Button>}
        {ended && <Button className="btn" onClick={actions.logout}>{t('plusEntrance.logout')}</Button>}
      </div>
    </section>
  </PlusEntranceLayer>;
}

function contentOf(kind: NoticeKind, state: DataLocationState, location: DataLocation): { text: string; note?: string; buttons: ReactNode } {
  const { account, current, left } = state, { actions } = location;
  const button = (label: string, onClick: () => void) => <Button className="btn" onClick={onClick}>{label}</Button>;
  const payment = () => button(t('dataLocation.action.updatePayment'), () => actions.openLink('billing'));
  const login = button(t('dataLocation.action.login'), () => actions.login({ ask: true }));
  switch (kind) {
    case 'link-down': return { text: spaced(t('dataLocation.notice.down', { place: nameInText(current) })), buttons: <CheckButton location={location} state={state} /> };
    case 'login-expired': return { text: t('dataLocation.notice.loginExpired'), buttons: login };
    case 'account-stopped': return { text: t('dataLocation.notice.accountStopped'), buttons: button(t('dataLocation.action.support'), () => actions.openLink('support')) };
    case 'moving': return { text: t('dataLocation.progress.moving'),
      buttons: button(t('dataLocation.progress.cancel'), () => location.show({ type: 'cancel-move', host: state.move!.startedOn! })) };
    case 'plan-ended': {
      const days = account.readableUntil ? daysUntil(account.readableUntil) : 0;
      return {
        text: account.paymentFailed ? t('dataLocation.notice.paymentFailed')
          : account.readableUntil ? t('dataLocation.notice.planEnded', { date: dayText(account.readableUntil) }) : t('dataLocation.row.planOver'),
        note: days > 0 ? t('dataLocation.notice.daysLeft', { count: days }) : undefined,
        buttons: <>
          {state.device === 'browser' ? button(t('plusEntrance.export'), () => actions.openLink('export'))
            : button(t('dataLocation.notice.move'), () => location.show({ type: 'choose', choice: state.pc ? 'pc' : 'server', go: false }))}
          {account.paymentFailed ? payment() : button(t('dataLocation.action.resume'), () => actions.openLink('resume'))}
        </>,
      };
    }
    case 'payment-failed': return { text: t('dataLocation.notice.paymentFailed'), buttons: payment() };
    case 'team-login': return { text: spaced(t('dataLocation.notice.teamLogin', { team: account.team })), buttons: login };
    case 'split': return { text: t('dataLocation.notice.split'), buttons: button(t('dataLocation.action.merge'), location.merge) };
    case 'left': {
      const mine = left.find(data => data.kind === 'this-pc');
      return { text: t('dataLocation.notice.left'), buttons: mine && button(t('dataLocation.action.add'), () => location.show({ type: 'add', id: mine.id })) };
    }
  }
}
