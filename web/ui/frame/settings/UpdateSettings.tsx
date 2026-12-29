import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { fmt } from '../../../i18n.mjs';
import { reducedMotion } from '../../../motion.mjs';
import { updateProgress, updateStopsLabel, updateSwitchNotice, type createUpdateSettings } from '../../data/update-settings.mjs';
import { UpdateStops } from '../icons';
import { Button } from '../../components/Button';
import { useShownMotion } from '../../components/useShownMotion';
import { Switch } from '../../components/Switch';
import { ConfirmDialog } from '../../patterns/ConfirmDialog';
import { useShows } from '../../patterns/useShows';
import type { Translate } from '../types';
import { createReleaseNotesState, ReleaseNotes, scrollToReleaseHeading } from './ReleaseNotes';

type Source = ReturnType<typeof createUpdateSettings>;
const phases = new Set(['idle', 'checking', 'current', 'available', 'downloading', 'downloaded', 'installing', 'error', 'unavailable']);
const histories = new WeakMap<Source, ReturnType<typeof createReleaseNotesState>>();
const reduceMotion = () => reducedMotion();

function UpdateHistory({ source, info, state, notesRequest }: { source: Source } & Pick<
  ReturnType<Source['getSnapshot']>, 'info' | 'state' | 'notesRequest'
>) {
  const history = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLDivElement>(null);
  let retained = histories.get(source);
  if (!retained) {
    retained = createReleaseNotesState();
    histories.set(source, retained);
  }
  useLayoutEffect(() => {
    if ((info || state?.releases?.length) && source.consumeNotesRequest(notesRequest)) {
      if (!scrollToReleaseHeading(heading.current, reduceMotion)) history.current?.scrollIntoView?.();
    }
  }, [source, info, state, notesRequest]);
  return <div ref={history}>
    <ReleaseNotes info={info} state={state} retained={retained} headingRef={heading} reduceMotion={reduceMotion} />
  </div>;
}

export function UpdateSettings({ source, t }: { source: Source; t: Translate }) {
  const { state, info, busy, installing, failure, failedAction, notesRequest, stops } = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const shows = useShows();
  const [confirm, setConfirm] = useState(false);
  const [askAlpha, setAskAlpha] = useState(false);
  const focus = useRef<'confirm' | 'install' | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const installButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    source.setPageOpen(true);
    void source.loadFullNotes();
    return () => source.setPageOpen(false);
  }, [source]);
  useEffect(() => {
    if (state?.phase !== 'downloaded') setConfirm(false);
  }, [state?.phase]);

  const phase = state?.phase ?? 'idle';
  const { applying, downloading, progressing, progress, stage } = updateProgress(state ?? { phase }, installing, t);
  const confirming = confirm && phase === 'downloaded' && !applying;
  const lastChecked = state?.lastChecked ? t('updates.lastChecked', { when: fmt.dateTime(state.lastChecked) }) : '';
  const error = source.remote || state?.store ? '' : failure || state?.error || '';
  const pending = source.remote || state?.store ? null : updateSwitchNotice(state?.serverSwitch, t);
  let status = '', note = '', strong = false, showLast = false, alert = false, refused = false, switchShown = false;
  if (!state) status = t('settings.updates.loading');
  else if (source.remote) { status = t('remote.updateStatus'); note = t('remote.updateOnHost'); }
  else if (state.store) { status = t('updates.store.status'); note = t('updates.store.hint'); }
  else if (applying) { status = stage; note = t('updates.hint.applying'); }
  else if (confirming) { status = t('settings.updates.confirmTitle'); strong = true; note = t('settings.updates.confirmBody'); }
  else if (downloading) status = stage;
  else if (error) {
    status = error; strong = alert = true; note = lastChecked; refused = Boolean(failure) && failedAction === 'install';
    // 更新の確認などが失敗していても、サーバーの切り替えの待ち（理由・会話・「今すぐ切り替える」）は消さずに、補足の行へ出し続ける
    if (pending) { switchShown = true; note = [pending.status, pending.note].filter(Boolean).join(' '); }
  }
  else if (!state.enabled) status = source.desktop ? t('updates.hint.noAutoUpdate') : shows('updates.autoStatus') ? t('updates.phase.unavailable') : '';
  else {
    // i18n-dynamic: updates.phase.
    status = phase === 'idle' ? '' : t(`updates.phase.${phases.has(phase) ? phase : 'idle'}`) + (state.target ? ` · ${state.target}` : '');
    strong = ['available', 'downloaded'].includes(phase);
    showLast = Boolean(lastChecked) && !state.target;
    // 本体とサーバーの版が違うまま（切り替えが待っている）は、「最新バージョンです」と出さず、待っている理由を出す
    if (pending) {
      switchShown = true;
      if (['available', 'downloaded'].includes(phase)) note = pending.status;
      else { status = pending.status; strong = true; showLast = false; note = pending.note; }
    }
  }
  const working = busy || ['checking', 'downloading', 'installing'].includes(phase);
  // 出し隠しは切り替えの口に通す。フォーカスを移す効果は、出し終えた（hidden が外れた）あとに走らせたいので、これらより後に置く
  const statusLine = useShownMotion<HTMLParagraphElement>(Boolean(status));
  const lastLine = useShownMotion<HTMLSpanElement>(showLast);
  const progressBar = useShownMotion<HTMLDivElement>(progressing);
  const noteLine = useShownMotion<HTMLParagraphElement>(Boolean(note));
  const checkShown = Boolean(state?.enabled) && !confirming && !['available', 'downloading', 'installing'].includes(phase);
  const checkButton = useShownMotion<HTMLButtonElement>(checkShown, { kind: 'fast' });
  const downloadButton = useShownMotion<HTMLButtonElement>(phase === 'available', { kind: 'fast' });
  useShownMotion<HTMLButtonElement>(phase === 'downloaded' && !confirming && !applying, { kind: 'fast', ref: installButton });
  const confirmRow = useShownMotion<HTMLSpanElement>(confirming, { kind: 'fast' });
  const prefsRow = useShownMotion<HTMLDivElement>(Boolean(state?.enabled));
  const experimentalRow = useShownMotion<HTMLDivElement>(Boolean(state?.enabled));
  useLayoutEffect(() => {
    if (focus.current === 'confirm' && confirm) confirmButton.current?.focus();
    if (focus.current === 'install' && !confirm) installButton.current?.focus();
    focus.current = null;
  }, [confirm]);
  // 更新を断ったときに止めていた会話（desktop/main.cjs が更新の状態に載せる）。断りの文の下に題名を並べ、押すとその会話を開く
  // 切り替えを待っているとき（switchShown）は、切り替えを断った会話（pending.blockers）を同じ並びで出す
  const blockers = refused ? (state?.blockers ?? []).filter(blocker => blocker?.sessionId) : switchShown ? pending?.blockers ?? [] : [];
  const switchButton = useShownMotion<HTMLButtonElement>(switchShown && Boolean(pending?.retryable), { kind: 'fast' });
  const channel = state?.channel === 'alpha' || state?.channel === 'beta' ? state.channel : 'stable';
  // α は先行版も受け取る上に立つ（α のときは「ベータ」も選ばれた形）。正式版へ戻すと α も外れる
  const early = channel !== 'stable';
  function pickChannel(next: 'stable' | 'beta') {
    if (working || (next === 'beta') === early) return;
    void source.action('preferences', { channel: next });
  }
  // オンは確かめてから（閉じたら何も変えない）。オフは確かめず、先行版は受け取り続ける
  function toggleAlpha() {
    if (working) return;
    if (channel === 'alpha') void source.action('preferences', { channel: 'beta' });
    else setAskAlpha(true);
  }

  return <>
    <div className="t-head"><div className="t-id">
      <p className="t-ver">Pleiad {state?.version || info?.version || ''}</p>
      <p className={strong ? 't-status strong' : 't-status'} ref={statusLine} role={alert ? 'alert' : 'status'} aria-live={alert ? 'assertive' : 'polite'}>
        <span>{status}</span><span className="t-last" ref={lastLine}>{showLast ? lastChecked : ''}</span>
      </p>
      <div className={applying || progress === null ? 't-bar ind' : 't-bar'} role="progressbar" ref={progressBar}
        aria-label={downloading && !applying ? t('settings.updates.downloadProgress') : stage} aria-valuenow={downloading && !applying ? progress ?? undefined : undefined}>
        <i style={{ width: downloading && !applying && progress !== null ? `${progress}%` : undefined }} />
      </div>
      <p className="t-note" ref={noteLine}>{note}</p>
      {blockers.length > 0 && <div className="t-blockers" id="updateBlockers">
        <p className="t-blockers-label" id="updateBlockersLabel">{t('settings.updates.blockers')}</p>
        <ul aria-labelledby="updateBlockersLabel">{blockers.map(blocker => <li key={blocker.sessionId}>
          <Button className="t-blocker" data-session={blocker.sessionId} title={blocker.title || undefined}
            onClick={() => source.openConversation(blocker.sessionId)}>{blocker.title || t('settings.updates.blockerUntitled')}</Button>
        </li>)}</ul>
      </div>}
    </div><div className="t-acts">
      {/* 入れる前に、今更新すると引き継げない会話が動いていることを印で示す（説明は title と aria-label。docs/specs/host.md） */}
      {phase === 'downloaded' && !applying && <UpdateStops id="updateStops" label={updateStopsLabel(stops)} />}
      <Button className={phase === 'downloaded' ? 'btn' : 'btn btn-quiet'} disabled={working} ref={checkButton}
        onClick={() => void source.action('check')}>{phase === 'error' ? t('updates.retry') : t('settings.updates.check')}</Button>
      <Button className="btn btn-primary" disabled={working} ref={switchButton}
        onClick={() => void source.action('switch')}>{t('settings.updates.switchNow')}</Button>
      <Button className="btn btn-primary" disabled={working} ref={downloadButton}
        onClick={() => void source.action('download')}>{t('settings.updates.download')}</Button>
      <Button className="btn btn-primary" ref={installButton} disabled={working}
        onClick={() => { focus.current = 'confirm'; setConfirm(true); }}>{t('settings.updates.install')}</Button>
      <span id="updateConfirm" ref={confirmRow}>
        <Button className="btn btn-quiet" disabled={working} onClick={() => { focus.current = 'install'; setConfirm(false); }}>{t('settings.updates.later')}</Button>
        <Button className="btn btn-primary" ref={confirmButton} disabled={working}
          onClick={() => { setConfirm(false); void source.action('install'); }}>{t('settings.updates.confirmInstall')}</Button>
      </span>
    </div></div>
    <p className="t-docs"><a className="md-link" href="https://pleiad.dev/docs/" target="_blank" rel="noopener noreferrer">{t('settings.updates.docs')}</a></p>
    <div className="t-prefs" ref={prefsRow}>
      <div className={working ? 'rm-mrow off' : 'rm-mrow'}>
        <span className="rm-lbl">{t('settings.updates.channel')}</span>
        <div className="seg" role="group" aria-label={t('settings.updates.channel')}>
          {/* i18n-dynamic: settings.updates.channel */}
          {(['stable', 'beta'] as const).map(value => <Button key={value} className={early === (value === 'beta') ? 'on' : undefined}
            data-channel={value} aria-pressed={early === (value === 'beta')} aria-disabled={working}
            onClick={() => pickChannel(value)}>{t(value === 'beta' ? 'settings.updates.channelBeta' : 'settings.updates.channelStable')}</Button>)}
        </div>
      </div>
    </div>
    <div className="t-sec t-exp" ref={experimentalRow}><h3>{t('settings.updates.experimental')}</h3>
      <div className={working ? 'rm-mrow off' : 'rm-mrow'}>
        <span className="rm-lbl">{t('settings.updates.alpha')}</span>
        <Switch aria-label={t('settings.updates.alpha')} aria-disabled={working} checked={channel === 'alpha'} onClick={toggleAlpha} />
      </div>
    </div>
    <div className="t-sec"><h3>{t('settings.updates.releaseNotes')}</h3>
      <UpdateHistory source={source} info={info} state={state} notesRequest={notesRequest} />
    </div>
    {askAlpha && <ConfirmDialog id="alphaConfirm" className="t-alpha-dialog" title={t('settings.updates.alphaConfirm.title')}
      message={t('settings.updates.alphaConfirm.unstable')} confirmLabel={t('settings.updates.alphaConfirm.accept')} confirmDisabled={working}
      onClose={() => setAskAlpha(false)}
      onConfirm={() => { setAskAlpha(false); void source.action('preferences', { channel: 'alpha' }); }}>
      <p className="confirm-dialog-message">{t('settings.updates.alphaConfirm.leave')}</p>
      <p className="confirm-dialog-message">{t('settings.updates.alphaConfirm.data')}</p>
      <p className="confirm-dialog-message">{t('settings.updates.alphaConfirm.report')}</p>
    </ConfirmDialog>}
  </>;
}
