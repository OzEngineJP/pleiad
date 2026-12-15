// Plus のブラウザーのホストの接続（web/plus-host-transport.mjs の plusHost）→ 入口の案内（web/plus-host-link.mjs・web/connection-status.mjs）。
// 運用の PC が無く、クラウドのホストが止まっているアカウントで、会話やボットを選ぶと「接続が切れました。再接続しています…」のまま戻らなかった不具合の試験。
//   - 状態ごとに文言と次の一手が替わる。「接続が切れました」は本当に切れた（reconnecting）ときだけ
//   - 止まっているクラウドのホストは、開いただけでは起こさない。人が「起動する」を押したときだけ起こす（起動中 → 接続）
//   - 起動できない理由（空きが無い・クレジット・ホストの上限）と、使えるホストが無いことを、理由と次の一手つきで出す
//   - つながっていない状態で画面に入ったら、やり直す（待ちの間は何もしない）。1.5 秒ごとの空回りはしない
import { createConnectionStatus } from '../../web/connection-status.mjs';
import { createPlusHostLink, noticeOf } from '../../web/plus-host-link.mjs';
import { requestBotAccess } from '../../web/bot-enablement.mjs';
import { classifyHostState } from '../../web/host-connection.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

const OWN = 'ownhostownhostownhoqgp5zic';

export const name = 'plus-host-link';
export const title = 'Plus のホストの接続 → 入口の案内（クラウドの自動起動・理由と次の一手・やり直し）';

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup({ cloudEnabled = true } = {}) {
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
    close: () => { calls.push('close'); },
  };
  const link = createPlusHostLink({ plusHost: host, connStatus,
    offline: () => events.push('offline'), online: () => events.push('online'),
    versionMismatch: () => events.push('versionMismatch'),
    setTimer, clearTimer, now: () => clock, pollMs: 10_000, retryGapMs: 3000 });
  return { host, link, connStatus, calls, events, navigated, said,
    get view() { return view; }, timers: () => timers, reconnects: () => reconnects,
    flush: () => { const run = timers; timers = []; for (const h of run) h.fn(); }, advance: (ms) => { clock += ms; },
    count: (name) => calls.filter((c) => c === name).length };
}

export default async function (t) {
  setOwnHostSource(() => OWN);
  // ---- noticeOf: 状態 → 案内
  {
    const n = (state, reason, cloudEnabled = true) => noticeOf({ state, reason, cloudEnabled });
    t.ok('ブラウザーの一時停止は再接続できる専用の案内にする',
      n('stopped', 'browser_halted').id === 'browserHalted' && n('stopped', 'browser_halted').action === 'retry'
      && n('stopped', 'shutdown').id === 'closed');
    t.ok('止まっているクラウドは案内しない', n('cloud-stopped') === null);
    t.ok('止まっているクラウドで、クラウドのホストが無効のアカウント → 案内だけ（押せるものが無い）', n('cloud-stopped', undefined, false).id === 'cloudOff' && !n('cloud-stopped', undefined, false).action);
    t.ok('起動中も案内しない', n('cloud-starting') === null);
    t.ok('空きが無い・クレジット・ホストの上限は、理由ごとの案内（起動し直せる）',
      n('cloud-stopped', 'capacity').id === 'capacity' && n('cloud-unavailable', 'tenant_credit_exhausted').id === 'credit'
      && n('cloud-stopped', 'tenant_host_limit').id === 'hostLimit' && n('cloud-stopped', 'capacity').action === 'start');
    t.ok('起動できない（runner_unavailable・unavailable）→ 「やり直す」', n('cloud-unavailable', 'runner_unavailable').id === 'unavailable'
      && n('cloud-unavailable').id === 'unavailable' && n('cloud-unavailable').action === 'retry');
    t.ok('一時的に落ちたクラウド（runtime_exited 等・未知の理由）→ 起こしてみる案内（もう一度つなぐ）',
      ['runtime_exited', 'startup_container_exited', 'startup_failed', 'relay_timeout', 'host_unreachable',
        'egress_policy_changed', 'storage_archiving', 'storage_unavailable', 'storage_full', 'future_reason']
        .every((reason) => n('cloud-stopped', reason) === null));
    t.ok('理由付きでもクラウドが無効なら案内だけ・名簿の外は確かめ直し',
      n('cloud-stopped', 'runtime_exited', false).id === 'cloudOff' && !n('cloud-stopped', 'runtime_exited', false).action
      && n('cloud-stopped', 'cloud_hosts_pending').id === 'cloudPending' && n('cloud-stopped', 'cloud_hosts_pending').action === 'retry');
    t.ok('使えるホストが無い → 「やり直す」の案内', n('no-host').id === 'noHost' && n('no-host').action === 'retry');
    t.ok('PC が起きていない → 見に行く（poll）', n('host-offline').id === 'hostOffline' && n('host-offline').poll === true);
    t.ok('エラー・止まったは切れたとは言わず「やり直す」', n('error').id === 'error' && n('stopped').id === 'closed' && n('error').action === 'retry');
    t.ok('クラウドの準備待ち（cloud_hosts_pending）は案内、ほかの access-denied は止まった案内（HELD）',
      n('access-denied', 'cloud_hosts_pending').id === 'cloudPending' && n('access-denied', 'forbidden') === null);
    t.ok('ワークスペースから外された共有ホストは、やり直しの無い案内（実行中の停止を知らせる）',
      n('access-denied', 'host_removed').id === 'hostRemoved' && !n('access-denied', 'host_removed').action);
    t.ok('一覧に残っているホストの 404 は外されたと言わず、持ち主・管理者に確かめたあとやり直せる案内',
      n('access-denied', 'host_unavailable').id === 'hostUnavailable' && n('access-denied', 'host_unavailable').action === 'retry');
    t.ok('URL のワークスペースが見つからない → 案内だけ（別のワークスペースへ黙って移らない）',
      n('access-denied', 'workspace_not_found')?.id === 'workspaceMissing' && !n('access-denied', 'workspace_not_found')?.action);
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

  for (const [reason, notice] of [['capacity', 'capacity'], ['tenant_credit_exhausted', 'credit'],
    ['tenant_host_limit', 'hostLimit'], [undefined, 'cloudOff']]) {
    const s = setup({ cloudEnabled: Boolean(reason) });
    s.host.publish({ state: reason === 'capacity' ? 'cloud-unavailable' : 'cloud-stopped', reason, host: { kind: 'cloud' } });
    const connection = { get state() { return classifyHostState('plus', s.host.status.state); }, cloud: true };
    const allowed = await requestBotAccess({ plusHost: s.host, hostConnections: { hostConnection: () => connection } }, OWN);
    t.ok(`作成時も ${notice} の案内を残して起こさない`, !allowed && s.view.id === notice && s.count('wake') === 0);
    s.link.dispose();
  }

  for (const changed of [{ tenant: { id: 'other' } }, { accountId: 'other' }]) {
    const initial = { host: { id: 'cloud:new' }, freshCloud: true, accountId: 'first', tenant: { id: 'org' } };
    const plusHost = { status: initial };
    const connection = {
      cloud: true, state: 'cloud-stopped',
      async wake() {
        plusHost.status = { ...initial, ...changed, freshCloud: false, host: { id: OWN, kind: 'cloud' } };
        connection.state = 'ready';
        return true;
      },
    };
    let checked = false;
    const host = { plusHost, hostConnections: { hostConnection: () => connection },
      botEnablement: { request() { checked = true; return true; } } };
    const result = await requestBotAccess(host, initial.host.id).catch(error => error.code);
    t.ok('初回起動中に組織かアカウントを切り替えたら設定も読まない', result === 'NO_HOST' && !checked);
  }

  // PC 版の形: plusHost が無く、作成先の口（組織のクラウド）だけが cloud-stopped。口の状態で起こしてから bots.enabled を読む
  for (const wakes of [true, false]) {
    const events = [];
    const listeners = new Set();
    const connection = {
      state: 'cloud-stopped', cloud: true,
      onState: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      async wake() {
        events.push('wake');
        if (!wakes) return false;
        connection.state = 'ready';
        for (const fn of listeners) fn({ state: 'ready' });
        return true;
      },
    };
    const host = {
      hostConnections: { hostConnection: (id) => (id === 'org-cloud' ? connection : null) },
      botEnablement: { request: async () => { events.push(`bots.enabled:${connection.state}`); return 'on'; } },
    };
    const result = await requestBotAccess(host, 'org-cloud').then((v) => v, (e) => e);
    t.ok(wakes ? 'PC 版の形: 停止中のクラウドは、作成の確定で起こしてから bots.enabled を読む' : 'PC 版の形: 起こせなければ bots.enabled を読まず hostUnavailable で失敗する',
      wakes ? result === 'org-cloud' && events.join() === 'wake,bots.enabled:ready'
        : result instanceof Error && events.join() === 'wake', `${events.join()} / ${String(result)}`);
  }

  for (const [kind, freshCloud] of [['organization', false],['personal', false], ['organization', true], ['personal', true]]) {
    const s = setup();
    s.host.connect = async () => s.host.publish({ state: 'cloud-stopped', tenant: { kind }, freshCloud });
    s.link.enter();
    await tick();
    s.link.enter();
    await tick();
    t.ok(`${kind} の${freshCloud ? '未作成' : '停止中'}のクラウドを開いたときの起動回数`, s.count('wake') === 0);
    s.link.dispose();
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

  // ---- 止まっているクラウド: 開いただけでは起こさず、止まっている案内も起動中の案内も出さない
  {
    const s = setup();
    s.host.publish({ state: 'loading-hosts' });
    t.ok('つなぐ途中は何も変えない', s.view.kind === 'hidden' && s.events.length === 0);
    s.host.publish({ state: 'cloud-stopped', cloudState: 'stopped' });
    await tick(); await tick();
    t.ok('止まっているクラウドは案内にしない（送信は普段どおり押せる）',
      s.view.kind === 'hidden' && !s.connStatus.blocksSend() && s.count('wake') === 0);
    t.ok('止まっていることも「起動する」も読み上げない', s.said.every((x) => !x.includes('hostNotice.stopped')));
    t.ok('「接続が切れました」の 1.5 秒の時計も開き直しも走らない', s.timers().length === 0 && s.reconnects() === 0 && s.said.every((x) => !x.includes('connLost')));
    s.host.publish({ state: 'cloud-starting' });
    t.ok('起動中も案内せず、送信は押せる（送ったものは起動を待つ）', s.view.kind === 'hidden' && !s.connStatus.blocksSend());
    s.host.publish({ state: 'connecting' });
    s.host.publish({ state: 'ready' });
    t.ok('つながったら普段どおりで、送信が押せる', s.view.kind === 'hidden' && !s.connStatus.blocksSend() && s.events.at(-1) === 'online');
    s.host.publish({ state: 'cloud-stopped', cloudState: 'stopped' });
    await tick(); await tick();
    t.ok('つながった後にまた止まっても、自動では起こさず案内も出さない', s.count('wake') === 0 && s.view.kind === 'hidden');
  }

  // ---- クラウドが無効のアカウント: 起こせないので、送信は押せない
  {
    const s = setup({ cloudEnabled: false });
    s.host.publish({ state: 'cloud-stopped', cloudState: 'stopped' });
    t.ok('クラウドが無効のアカウントは、今までどおり送信を押せない', s.view.id === 'cloudOff' && s.connStatus.blocksSend());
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

  // ---- 一時的に落ちたクラウド（runtime_exited など）: 止まっていることは案内せず、自動で起こしもしない（送れば起こす）
  {
    const s = setup();
    const retryAt = new Date(5000).toISOString(); // setup の初期時刻は 1000
    s.host.publish({ state: 'cloud-stopped', reason: 'runtime_exited', cloudState: 'stopped', retryAt });
    await tick();
    t.ok('runtime_exited: 案内を出さず、自動では起こさない',
      s.count('wake') === 0 && s.view.kind === 'hidden' && !s.connStatus.blocksSend());
    s.link.enter();
    await tick();
    t.ok('runtime_exited で画面に入り直しても、自動で wake しない', s.count('wake') === 0 && s.view.kind === 'hidden');
    s.host.publish({ state: 'cloud-starting' });
    s.host.publish({ state: 'connecting' });
    s.host.publish({ state: 'ready' });
    t.ok('起きれば普段どおりつながる', s.view.kind === 'hidden' && !s.connStatus.blocksSend() && s.events.at(-1) === 'online');
    s.host.publish({ state: 'cloud-stopped', reason: 'runtime_exited', cloudState: 'stopped', retryAt: new Date(2000).toISOString() });
    await tick();
    t.ok('つながり直した後に再び runtime_exited でも、自動では起こさず案内も出さない', s.count('wake') === 0 && s.view.kind === 'hidden');
    s.host.publish({ state: 'cloud-stopped', reason: 'capacity', cloudState: 'stopped', retryAt: new Date(35_000).toISOString() });
    t.ok('起こせない理由（capacity）は、今までどおりその案内を出す', s.view.kind === 'host' && s.view.id === 'capacity');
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

  // ---- 使えるホストが無い・PC が起きていない
  {
    const s = setup();
    s.host.publish({ state: 'no-host' });
    t.ok('使えるホストが無い: 案内と「やり直す」（切れたとは言わない）', s.view.kind === 'host' && s.view.id === 'noHost' && s.view.action === 'retry' && s.timers().length === 0);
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
    t.ok('止まった案内から止まっているクラウドに替われば、止まった案内は消え、「起動する」は出ない', s.view.kind === 'hidden', JSON.stringify(s.view));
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
    s.host.publish({ state: 'approval-required', host: { id: 'pc1' } });
    s.link.enter();
    t.ok('起動中・許可待ちの間は何もしない', s.count('retry') === 0);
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
    t.ok('使えるホストが無い・起動できない・PC が起きていない でも、入るたびにやり直す', s.count('retry') === 5);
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
    s.connStatus.setHostNotice({ id: 'stopped', action: 'start', sendable: true });
    t.ok('送れば起動する案内は送信を押せる', !s.connStatus.blocksSend());
    t.ok('起こさない道（シェル）では、その案内でも押せない', s.connStatus.blocksSend({ wake: false }));
    s.connStatus.setHostNotice({ id: 'credit', action: 'start' });
    t.ok('送れば起動する案内でなければ、今までどおり押せない', s.connStatus.blocksSend());
    s.connStatus.setHostNotice(null);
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
