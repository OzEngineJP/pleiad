// Plus のブラウザーのホストの接続（web/plus-host-transport.mjs の plusHost）→ 入口の案内（web/plus-host-link.mjs・web/connection-status.mjs）。
// 運用の PC が無く、クラウドのホストが止まっているアカウントで、会話やボットを選ぶと「接続が切れました。再接続しています…」のまま戻らなかった不具合の試験。
//   - 状態ごとに文言と次の一手が替わる。「接続が切れました」は本当に切れた（reconnecting）ときだけ
//   - 止まっているクラウドのホストは、開いたときに 1 回だけ自動で起こす（起動中 → 接続）。続きは「起動する」の操作
//   - クラウドのホストの確認が要るときはダイアログを出す。確認は押されたときだけ呼ぶ（勝手に確認しない）
//   - 起動できない理由（空きが無い・クレジット・ホストの上限）と、使える PC が無いことを、理由と次の一手つきで出す
//   - つながっていない状態で画面に入ったら、やり直す（待ち・確認の間は何もしない）。1.5 秒ごとの空回りはしない
import { createConnectionStatus } from '../../web/connection-status.mjs';
import { createPlusHostLink, noticeOf } from '../../web/plus-host-link.mjs';

export const name = 'plus-host-link';
export const title = 'Plus のホストの接続 → 入口の案内（クラウドの自動起動・確認ダイアログ・理由と次の一手・やり直し）';

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup({ cloudEnabled = true, confirmUrl = 'https://account.example/confirm?x=1', confirmFails = false } = {}) {
  let view = { kind: 'hidden' };
  let timers = [];
  let clock = 1000;
  const setTimer = (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; };
  const clearTimer = (h) => { timers = timers.filter((x) => x !== h); };
  const said = [];
  const calls = [];
  const events = [];
  const navigated = [];
  let reconnects = 0;
  const connStatus = createConnectionStatus({ present: (next) => { view = next; }, announce: (text) => said.push(text),
    t: (k, o) => (o ? `[${k}|${Object.values(o).join(',')}]` : `[${k}]`), time: (ms) => `T${ms}`,
    check: async () => 'unreachable', reconnect: () => { reconnects++; }, setTimer, clearTimer, now: () => clock });
  const listeners = new Set();
  const host = {
    status: { state: 'idle', cloudEnabled },
    subscribeStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    publish(next) { host.status = { cloudEnabled, ...next }; for (const fn of [...listeners]) fn(host.status); },
    connect: async () => { calls.push('connect'); },
    retry: async () => { calls.push('retry'); },
    wakeCloud: async () => { calls.push('wake'); },
    confirmCloud: async () => { calls.push('confirm'); if (confirmFails) throw new Error('confirm failed'); return confirmUrl; },
    close: () => { calls.push('close'); },
  };
  const link = createPlusHostLink({ plusHost: host, connStatus,
    offline: () => events.push('offline'), online: () => events.push('online'),
    versionMismatch: () => events.push('versionMismatch'),
    navigate: (url) => navigated.push(url), setTimer, clearTimer, now: () => clock, pollMs: 10_000, retryGapMs: 3000 });
  return { host, link, connStatus, calls, events, navigated, said,
    get view() { return view; }, timers: () => timers, reconnects: () => reconnects,
    flush: () => { const run = timers; timers = []; for (const h of run) h.fn(); }, advance: (ms) => { clock += ms; },
    count: (name) => calls.filter((c) => c === name).length };
}

export default async function (t) {
  // ---- noticeOf: 状態 → 案内
  {
    const n = (state, reason, cloudEnabled = true) => noticeOf({ state, reason, cloudEnabled });
    t.ok('止まっているクラウド（起動できる）→ 「起動する」', n('cloud-stopped').id === 'stopped' && n('cloud-stopped').action === 'start');
    t.ok('止まっているクラウドで、クラウドのホストが無効のアカウント → 案内だけ（押せるものが無い）', n('cloud-stopped', undefined, false).id === 'cloudOff' && !n('cloud-stopped', undefined, false).action);
    t.ok('起動中・確認中は待ち', n('cloud-starting').wait === true && n('cloud-confirming').wait === true);
    t.ok('確認が要る → ダイアログつき', n('cloud-confirmation-required').action === 'confirm' && n('cloud-confirmation-required').dialog === true && n('cloud-confirmation-required').id === 'confirm');
    t.ok('確認に失敗して戻った → 理由つきの確認', n('cloud-confirmation-required', 'device_not_found').id === 'confirmFailed');
    t.ok('空きが無い・クレジット・ホストの上限は、理由ごとの案内（起動し直せる）',
      n('cloud-stopped', 'capacity').id === 'capacity' && n('cloud-unavailable', 'tenant_credit_exhausted').id === 'credit'
      && n('cloud-stopped', 'tenant_host_limit').id === 'hostLimit' && n('cloud-stopped', 'capacity').action === 'start');
    t.ok('起動できない（runner_unavailable・unavailable）→ 「やり直す」', n('cloud-unavailable', 'runner_unavailable').id === 'unavailable'
      && n('cloud-unavailable').id === 'unavailable' && n('cloud-unavailable').action === 'retry');
    t.ok('一時的に落ちたクラウド（runtime_exited 等・未知の理由）→ 起こしてみる案内（もう一度つなぐ）',
      ['runtime_exited', 'startup_container_exited', 'startup_failed', 'relay_timeout', 'host_unreachable',
        'egress_policy_changed', 'storage_archiving', 'storage_unavailable', 'storage_full', 'future_reason']
        .every((reason) => n('cloud-stopped', reason).id === 'unavailable' && n('cloud-stopped', reason).action === 'start'));
    t.ok('理由付きでもクラウドが無効なら案内だけ・名簿の外は確かめ直し',
      n('cloud-stopped', 'runtime_exited', false).id === 'cloudOff' && !n('cloud-stopped', 'runtime_exited', false).action
      && n('cloud-stopped', 'cloud_hosts_pending').id === 'cloudPending' && n('cloud-stopped', 'cloud_hosts_pending').action === 'retry');
    t.ok('使える PC が無い → 「やり直す」の案内', n('no-host').id === 'noHost' && n('no-host').action === 'retry');
    t.ok('PC が起きていない → 見に行く（poll）', n('host-offline').id === 'hostOffline' && n('host-offline').poll === true);
    t.ok('エラー・止まったは切れたとは言わず「やり直す」', n('error').id === 'error' && n('stopped').id === 'closed' && n('error').action === 'retry');
    t.ok('クラウドの準備待ち（cloud_hosts_pending）は案内、ほかの access-denied は止まった案内（HELD）',
      n('access-denied', 'cloud_hosts_pending').id === 'cloudPending' && n('access-denied', 'forbidden') === null);
    t.ok('つなぐ途中・つながった・切れた（reconnecting）は案内にしない', ['idle', 'loading-hosts', 'connecting', 'ready', 'reconnecting', 'sign-in-required', 'version-mismatch']
      .every((s) => n(s) === null));
    const pc = { id: 'pc1', name: 'office-pc', kind: 'pc', status: 'ready' };
    t.ok('PC の許可が要る → PC の名前つきで「PC に許可を頼む」（止まった案内にしない）',
      noticeOf({ state: 'approval-required', host: pc }).id === 'approve' && noticeOf({ state: 'approval-required', host: pc }).action === 'approve'
      && noticeOf({ state: 'approval-required', host: pc }).params.host === 'office-pc');
    t.ok('PC の許可を待っている → PC の名前と確認コード（押すものは無い）',
      noticeOf({ state: 'approval-waiting', host: pc, code: '123456' }).id === 'approving' && !noticeOf({ state: 'approval-waiting', host: pc, code: '123456' }).action
      && noticeOf({ state: 'approval-waiting', host: pc, code: '123456' }).params.code === '123456');
    t.ok('名前の無い PC は id で呼ぶ', noticeOf({ state: 'approval-required', host: { id: 'pc1' } }).params.host === 'pc1');
    const stale = noticeOf({ state: 'update-required', host: { ...pc, updateRequired: true } });
    t.ok('PC の Pleiad が古い → PC の名前つきで「この PC の Pleiad を更新してください」と「もう一度確かめる」',
      stale.id === 'updatePc' && stale.action === 'retry' && stale.params.host === 'office-pc');
    t.ok('組織の古い PC（一覧に無く名前だけ）も名前で呼ぶ', noticeOf({ state: 'update-required', name: 'team-pc' }).params.host === 'team-pc');
    {
      const s = setup();
      s.host.publish({ state: 'update-required', host: { ...pc, updateRequired: true } });
      s.link.enter();
      t.ok('更新の案内のまま画面に入ると、やり直す（PC で更新したあとにつながる）', s.view.kind === 'host' && s.count('retry') === 1);
    }
  }

  // ---- PC の許可（ブラウザーで「ホストでもう一度の許可が要ります」のまま、押せるものも無く会話が使えなかった不具合）
  {
    const s = setup();
    s.host.approve = () => { s.calls.push('approve'); s.host.publish({ state: 'connecting', host: { id: 'pc1', name: 'office-pc' } }); };
    s.host.publish({ state: 'approval-required', host: { id: 'pc1', name: 'office-pc' } });
    t.ok('許可の無い PC に断られた: 止まった案内（ホストの一覧に戻って…）ではなく、PC の名前と「PC に許可を頼む」',
      s.view.kind === 'host' && s.view.id === 'approve' && s.view.action === 'approve'
      && s.view.title === '[app.hostNotice.approve.title|office-pc]' && s.view.actionLabel === '[app.hostNotice.approve.action]');
    t.ok('止まった案内（remoteStop.reapprove）は読み上げない・送信は押せない',
      s.said.join() === '[app.hostNotice.approve.title|office-pc] [app.hostNotice.approve.body|office-pc]' && s.connStatus.blocksSend());
    t.ok('勝手に PC へ窓を出さない', s.count('approve') === 0);
    s.link.enter();
    t.ok('画面に入り直しても、勝手にやり直さない（PC の窓は押されたときだけ）', s.count('retry') === 0 && s.count('approve') === 0);
    s.connStatus.hostAction('approve');
    await tick();
    t.ok('「PC に許可を頼む」で plusHost.approve() を呼び、つないでいる間は待ちの案内', s.count('approve') === 1 && s.view.kind === 'wait'
      && s.view.text === '[app.hostNotice.connecting.title]');
    s.host.publish({ state: 'approval-waiting', code: '123456', host: { id: 'pc1', name: 'office-pc' } });
    t.ok('PC の画面で許可を待つ間は、PC の名前と確認コードを出す（ホストに出る数字と見比べられる）',
      s.view.kind === 'host' && s.view.id === 'approving' && s.view.action === ''
      && s.view.title === '[app.hostNotice.approving.title|office-pc,123456]' && s.view.text === '[app.hostNotice.approving.body|office-pc,123456]');
    t.ok('待つ間も送信は押せない', s.connStatus.blocksSend());
    s.host.publish({ state: 'connecting' });
    s.host.publish({ state: 'ready' });
    t.ok('PC で許可されてつながれば、案内は消える', s.view.kind === 'hidden' && !s.connStatus.blocksSend() && s.events.at(-1) === 'online');
  }
  {
    const s = setup();
    s.host.approve = () => { s.calls.push('approve'); };
    s.host.publish({ state: 'approval-required', host: { id: 'pc1', name: 'office-pc' } });
    s.connStatus.hostAction('approve');
    await tick(); await tick();
    t.ok('approve が状態を変えずに返ったら、待ちのまま残さず「PC に許可を頼む」に戻る', s.view.kind === 'host' && s.view.id === 'approve');
  }

  // ---- 止まっているクラウド: 自動で起こす（1 回）→ 起動中 → 接続
  {
    const s = setup();
    s.host.publish({ state: 'loading-hosts' });
    t.ok('つなぐ途中は何も変えない', s.view.kind === 'hidden' && s.events.length === 0);
    s.host.publish({ state: 'cloud-stopped', cloudState: 'stopped' });
    t.ok('止まっているクラウド: 切れた一行ではなく、すぐ「起動しています…」の待ち（入力欄の上の 1 か所）',
      s.view.kind === 'wait' && s.view.text === '[app.hostNotice.starting.title]' && s.view.side === undefined);
    t.ok('「接続が切れました」の 1.5 秒の時計も開き直しも走らない', s.timers().length === 0 && s.reconnects() === 0 && s.said.every((x) => !x.includes('connLost')));
    t.ok('画面の「切れている」の印は 1 回（承認の待ちの片付け）', s.events.join() === 'offline');
    t.ok('送信は押せない（押しても届かない）', s.connStatus.blocksSend());
    t.ok('読み上げは 1 回（起動しています）', s.said.join() === '[app.hostNotice.starting.title]');
    await tick();
    t.ok('止まっているクラウドは自動で 1 回起こす', s.count('wake') === 1);
    // wakeCloud が状態を変えずに返った（状態は cloud-stopped のまま）: 待ちのまま残さず「起動する」に戻る
    await tick();
    t.ok('起動を頼んで状態が変わらなければ、待ちのまま残さず「起動する」に戻る',
      s.view.kind === 'host' && s.view.id === 'stopped' && s.view.action === 'start' && s.view.actionLabel === '[app.hostNotice.stopped.action]'
      && s.view.title === '[app.hostNotice.stopped.title]' && s.view.side === s.view.title);
    t.ok('自動の起動はそれきり（もう 1 回は起こさない）', s.count('wake') === 1);
    // 押された: 起動中 → 接続
    s.connStatus.hostAction('start');
    t.ok('「起動する」で待ちの案内に替わり、起こす', s.view.kind === 'wait' && s.count('wake') === 2);
    s.host.publish({ state: 'cloud-starting' });
    t.ok('起動中', s.view.kind === 'wait' && s.view.text === '[app.hostNotice.starting.title]');
    s.host.publish({ state: 'connecting' });
    s.host.publish({ state: 'ready' });
    t.ok('つながったら案内は消え、送信が押せる', s.view.kind === 'hidden' && !s.connStatus.blocksSend() && s.events.at(-1) === 'online');
    t.ok('起動中から接続まで、切れた一行は一度も出ていない', s.said.every((x) => !x.includes('connLost')) && s.timers().length === 0);
    // 次に止まったら、また自動で 1 回起こす（開き直すたびに 1 回）
    s.host.publish({ state: 'cloud-stopped', cloudState: 'stopped' });
    await tick(); await tick();
    t.ok('つながった後にまた止まったら、また 1 回だけ自動で起こす', s.count('wake') === 3);
  }

  // ---- 起こせない理由は、自動で起こさず、理由と次の一手
  {
    const s = setup();
    s.host.publish({ state: 'cloud-stopped', reason: 'tenant_credit_exhausted', cloudState: 'stopped' });
    await tick();
    t.ok('クレジット切れ: 自動で起こさない', s.count('wake') === 0);
    t.ok('クレジット切れ: 理由と「起動する」', s.view.kind === 'host' && s.view.id === 'credit' && s.view.action === 'start' && s.view.text === '[app.hostNotice.credit.body]');
    s.host.publish({ state: 'cloud-unavailable', reason: 'capacity', cloudState: 'stopped' });
    t.ok('空きが無い: 理由の案内に替わる', s.view.id === 'capacity' && s.count('wake') === 0);
    s.host.publish({ state: 'cloud-unavailable', reason: 'runner_unavailable', cloudState: 'unavailable', retryAt: '2026-12-01T00:00:00Z' });
    t.ok('起動できない（runner_unavailable）: 「やり直す」', s.view.id === 'unavailable' && s.view.action === 'retry');
    s.connStatus.hostAction('retry');
    t.ok('「やり直す」は plusHost.retry() を呼ぶ（待ちの案内に替えて）', s.count('retry') === 1 && s.view.kind === 'wait' && s.view.text === '[app.hostNotice.connecting.title]');
    await tick();
    t.ok('retry が状態を変えずに返ったら、案内に戻る（待ちのまま残さない）', s.view.kind === 'host' && s.view.id === 'unavailable');
    s.host.publish({ state: 'cloud-stopped', reason: 'capacity', cloudState: 'stopped', retryAt: '2026-12-01T00:00:00Z' });
    s.advance(3500);
    s.link.enter();
    await tick();
    t.ok('空きが無い（capacity）は自動で起きず、画面に入り直しても wake しない', s.view.id === 'capacity' && s.count('wake') === 0);
  }

  // ---- 一時的に落ちたクラウド（runtime_exited）: 自動で何度も起こさず、「もう一度つなぐ」で retryAt 後なら wake する
  {
    const s = setup();
    const retryAt = new Date(5000).toISOString(); // setup の初期時刻は 1000
    s.host.publish({ state: 'cloud-stopped', reason: 'runtime_exited', cloudState: 'stopped', retryAt });
    await tick();
    t.ok('runtime_exited: 自動では起こさず「もう一度つなぐ」の案内を出す',
      s.count('wake') === 0 && s.view.kind === 'host' && s.view.id === 'unavailable'
      && s.view.actionLabel === '[app.hostNotice.unavailable.action]');
    s.link.enter();
    await tick();
    t.ok('runtime_exited で画面に入り直しても、自動で wake しない', s.count('wake') === 0);
    s.connStatus.hostAction(s.view.action);
    t.ok('retryAt を過ぎる前に「もう一度つなぐ」を押しても wake せず、状態を見直す（retry）',
      s.count('wake') === 0 && s.count('retry') === 1 && s.view.kind === 'wait' && s.view.text === '[app.hostNotice.connecting.title]');
    await tick();
    t.ok('見直しても止まったままなら案内に戻る', s.view.kind === 'host' && s.view.id === 'unavailable');

    s.advance(4000); // 5000 === retryAt
    s.connStatus.hostAction(s.view.action);
    t.ok('retryAt を過ぎたあとに「もう一度つなぐ」を押すと wake を呼び、起動中の待ちになる',
      s.count('wake') === 1 && s.view.kind === 'wait' && s.view.text === '[app.hostNotice.starting.title]');
    s.host.publish({ state: 'cloud-starting' });
    s.host.publish({ state: 'connecting' });
    s.host.publish({ state: 'ready' });
    t.ok('起きれば案内が消えてつながる', s.view.kind === 'hidden' && !s.connStatus.blocksSend() && s.events.at(-1) === 'online');

    // 再び runtime_exited（今度は retryAt を過ぎている）: Plus が断ればその理由の案内に替わる
    s.host.publish({ state: 'cloud-stopped', reason: 'runtime_exited', cloudState: 'stopped', retryAt: new Date(2000).toISOString() });
    await tick();
    t.ok('つながり直した後に再び runtime_exited でも自動では起こさない', s.count('wake') === 1);
    s.host.wakeCloud = async () => {
      s.calls.push('wake');
      s.host.publish({ state: 'cloud-stopped', reason: 'capacity', cloudState: 'stopped', retryAt: new Date(35_000).toISOString() });
    };
    s.connStatus.hostAction(s.view.action);
    await tick();
    t.ok('「もう一度つなぐ」で wake を 1 回呼び、Plus が capacity で断ればその案内に替わる',
      s.count('wake') === 2 && s.view.kind === 'host' && s.view.id === 'capacity');
  }

  // ---- クラウドのホストが無効のアカウント: 案内だけ（自動で起こさず、押せるものも無い）
  {
    const s = setup({ cloudEnabled: false });
    s.host.publish({ state: 'cloud-stopped', cloudState: 'stopped' });
    await tick();
    t.ok('クラウドのホストが無効: 自動で起こさず、ボタンも無い', s.count('wake') === 0 && s.view.kind === 'host' && s.view.id === 'cloudOff' && s.view.action === '' && s.view.actionLabel === '');
    s.host.publish({ state: 'access-denied', reason: 'cloud_hosts_pending', httpStatus: 403 });
    t.ok('クラウドの準備待ち（cloud_hosts_pending）は止まった案内ではなく待ちの案内', s.view.kind === 'host' && s.view.id === 'cloudPending' && s.connStatus.phase === 'online');
  }

  // ---- 確認: ダイアログを出す。確認は押されたときだけ
  {
    const s = setup();
    s.host.publish({ state: 'cloud-confirmation-required', cloudState: 'stopped' });
    await tick();
    t.ok('確認が要る: ダイアログの文言を添えた案内', s.view.kind === 'host' && s.view.id === 'confirm' && s.view.action === 'confirm'
      && s.view.dialog?.title === '[app.hostNotice.confirmDialog.title]' && s.view.dialog?.yes === '[app.hostNotice.confirmDialog.yes]'
      && s.view.dialog?.no === '[app.hostNotice.confirmDialog.no]' && !s.view.dialog?.error);
    t.ok('勝手に確認しない・自動で起こさない', s.count('confirm') === 0 && s.count('wake') === 0 && s.navigated.length === 0);
    s.connStatus.hostAction('confirm');
    await tick();
    t.ok('確認は押されたときだけ呼び、返った URL（アカウントのページ）へ移る', s.count('confirm') === 1 && s.navigated.join() === 'https://account.example/confirm?x=1');
    // 確認に失敗して戻ってきた: 理由つきで、もう一度押せる
    s.host.publish({ state: 'cloud-confirming' });
    t.ok('確認中は待ち', s.view.kind === 'wait' && s.view.text === '[app.hostNotice.confirming.title]');
    s.host.publish({ state: 'cloud-confirmation-required', reason: 'device_not_found', httpStatus: 404 });
    t.ok('確認に失敗: 理由つきのダイアログ（もう一度押せる）', s.view.id === 'confirmFailed' && s.view.dialog?.error === '[app.hostNotice.confirmFailed.body]' && s.view.action === 'confirm');
  }
  {
    const s = setup({ confirmFails: true });
    s.host.publish({ state: 'cloud-confirmation-required' });
    s.connStatus.hostAction('confirm');
    await tick(); await tick();
    t.ok('confirmCloud が投げても移らず、案内に戻る', s.navigated.length === 0 && s.view.kind === 'host' && s.view.id === 'confirm');
  }

  // ---- 使える PC が無い・PC が起きていない
  {
    const s = setup();
    s.host.publish({ state: 'no-host' });
    t.ok('使える PC が無い: 案内と「やり直す」（切れたとは言わない）', s.view.kind === 'host' && s.view.id === 'noHost' && s.view.action === 'retry' && s.timers().length === 0);
    s.host.publish({ state: 'host-offline', hosts: [{ id: 'h1' }] });
    t.ok('PC が起きていない: 案内と「やり直す」', s.view.id === 'hostOffline' && s.view.action === 'retry');
    t.ok('PC が起きていない間は、案内を替えずに 10 秒ごとに見に行く', s.timers().length === 1 && s.timers()[0].ms === 10_000);
    s.flush();
    await tick();
    t.ok('見に行く（retry）。案内は点滅しない（待ちに替えない）', s.count('retry') === 1 && s.view.id === 'hostOffline');
    s.host.publish({ state: 'ready' });
    t.ok('PC が起きて、つながれば、見に行く時計は止まる', s.timers().length === 0 && s.view.kind === 'hidden');
  }

  // ---- 本当に切れた・待っても戻らない
  {
    const s = setup();
    s.host.publish({ state: 'ready' });
    s.host.publish({ state: 'reconnecting' });
    t.ok('reconnecting は切れた扱い（1.5 秒の時計と開き直し）', s.events.join() === 'online,offline' && s.timers().some((h) => h.ms === 1500) && s.view.kind === 'hidden');
    s.flush();
    t.ok('1.5 秒続いたら「接続が切れました」', s.view.kind === 'lost' && s.view.text === '[app.connLost]' && s.reconnects() === 1);
    s.host.publish({ state: 'ready' });
    s.connStatus.ready();
    t.ok('戻れば消える', s.view.kind === 'hidden');
  }
  {
    const s = setup();
    s.host.publish({ state: 'sign-in-required', httpStatus: 401 });
    t.ok('ログアウトは止まった案内（これまでどおり）', s.view.kind === 'stop' && s.view.title === '[app.remoteStop.signed-out.title]' && s.connStatus.blocksSend());
    s.host.publish({ state: 'access-denied', reason: 'forbidden' });
    t.ok('権限が無いは止まった案内', s.view.kind === 'stop' && s.view.title === '[app.remoteStop.blocked.title]');
    s.host.publish({ state: 'version-mismatch' });
    s.host.publish({ state: 'version-mismatch' });
    t.ok('版の不一致は止まった案内で、知らせは 1 回', s.view.kind === 'stop' && s.events.filter((e) => e === 'versionMismatch').length === 1);
    s.host.publish({ state: 'cloud-stopped', cloudState: 'stopped' });
    t.ok('止まった案内から待ちの案内に替われば、止まった案内は消える', s.view.kind === 'wait');
  }

  // ---- 画面に入ったとき（enter）
  {
    const s = setup();
    s.link.enter();
    await tick();
    t.ok('未接続（idle）なら始める', s.count('connect') === 1);
    s.host.publish({ state: 'connecting' });
    s.link.enter();
    t.ok('つなぐ途中は何もしない', s.count('retry') === 0 && s.count('connect') === 1);
    s.host.publish({ state: 'ready' });
    s.link.enter();
    t.ok('つながっているなら何もしない（今の接続を作り直さない）', s.count('retry') === 0 && s.count('connect') === 1);
    s.host.publish({ state: 'cloud-starting' });
    s.link.enter();
    s.host.publish({ state: 'cloud-confirmation-required' });
    s.link.enter();
    t.ok('起動中・確認の間は何もしない', s.count('retry') === 0);
    s.host.publish({ state: 'error', reason: 'network' });
    s.link.enter();
    await tick();
    t.ok('エラーならやり直す（今までは何もしなかった）', s.count('retry') === 1);
    s.link.enter();
    t.ok('続けて入っても 3 秒は空けて 1 回（1.5 秒ごとの空回りをしない）', s.count('retry') === 1);
    s.advance(3500);
    s.link.enter();
    await tick();
    t.ok('間を空ければもう 1 回', s.count('retry') === 2);
    s.host.publish({ state: 'no-host' });
    s.advance(3500);
    s.link.enter();
    s.host.publish({ state: 'cloud-unavailable', reason: 'runner_unavailable' });
    s.advance(3500);
    s.link.enter();
    s.host.publish({ state: 'host-offline' });
    s.advance(3500);
    s.link.enter();
    await tick();
    t.ok('使える PC が無い・起動できない・PC が起きていない でも、入るたびにやり直す', s.count('retry') === 5);
  }

  // ---- 片付け
  {
    const s = setup();
    s.link.dispose();
    s.host.publish({ state: 'cloud-stopped', cloudState: 'stopped' });
    t.ok('dispose で購読をやめ、接続を閉じる', s.count('close') === 1 && s.view.kind === 'hidden');
  }

  // ---- connection-status 側: 案内の出し入れ
  {
    const s = setup();
    s.connStatus.opened(); s.connStatus.ready();
    s.connStatus.setHostNotice({ id: 'noHost', action: 'retry' });
    t.ok('案内を出すと、切れた一行より先に案内（kind=host）', s.view.kind === 'host' && s.view.text === '[app.hostNotice.noHost.body]'
      && s.view.title === '[app.hostNotice.noHost.title]' && s.view.actionLabel === '[app.hostNotice.noHost.action]');
    t.ok('案内の間は切れても開き直さない', (() => { s.connStatus.closed(); s.flush(); return s.reconnects() === 0; })());
    s.connStatus.setHostNotice(null);
    t.ok('案内を消すと、切れた一行の流れに戻る', s.connStatus.phase === 'down');
    s.connStatus.opened(); s.connStatus.ready();
    t.ok('ready で案内も切れた一行も消える', s.view.kind === 'hidden' && !s.connStatus.blocksSend());
    s.connStatus.setHostNotice({ id: 'starting', wait: true });
    s.connStatus.ready();
    t.ok('ready は案内を消す', s.view.kind === 'hidden' && !s.connStatus.blocksSend());
    let ran = null;
    s.connStatus.setHostNotice({ id: 'noHost', action: 'retry', run: (a) => { ran = a; } });
    s.connStatus.hostAction('retry');
    t.ok('hostAction は案内の run を呼ぶ', ran === 'retry');
    s.connStatus.setHostNotice({ id: 'noHost', action: 'retry', run: () => { throw new Error('boom'); } });
    s.connStatus.hostAction('retry');
    s.connStatus.setHostNotice(null);
    s.connStatus.hostAction('retry');
    t.ok('run が投げても・案内が無くても落ちない', true);
  }
}
