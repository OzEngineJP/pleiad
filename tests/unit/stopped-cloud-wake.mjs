// 止まったクラウドへの、人が押した操作（各 op の whenStopped どおり）の振り分けの試験。
//   - 起こす操作（反応・bot の設定・ToDo・添付など）: 止まっていれば 1 回起こして、起きてから届ける。起きなければ届けずに cloud-stopped
//   - 使えない操作（検索・通知の数など）: 起こさず、画面に出す文言の鍵（messageKey）つきで失敗する。黙って握りつぶさない
//   - 読める操作: 起こさない（stopped-read）
//   - 添付の保存・プレビュー（HTTP）: 人が押したときだけ起こす。自動の表示（画像のインライン）は起こさない
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { createHostConnections } from '../../web/host-connection.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { STOPPED_MESSAGE_KEYS, treatmentOf } from '../../web/stopped-when.mjs';
import { registry } from '../../core/ops/index.mjs';

export const name = 'stopped-cloud-wake';
export const title = '止まったクラウドへの人の操作: 起こして届ける・使えないは文言つきで失敗・読み取りは起こさない';

const stoppedLists = { read: async () => ({ state: 'ready', sessions: [], channels: [{ id: 'c1' }], bots: [], statuses: [] }) };

/** 止まったクラウド 1 つと、それを開いたルーター。起こせるか（wakes）を選べる */
function setup({ wakes }) {
  const sent = [];
  const listeners = new Set();
  const peer = {
    state: 'cloud-stopped', ready: null, generation: 1,
    onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    request: async (command, args) => { sent.push({ command, args }); return { ok: true }; },
    http: async (path) => { sent.push({ http: path }); return { status: 200, headers: {}, bytes: new Uint8Array(0) }; },
    subscribe: () => () => {},
  };
  const hosts = createHostConnections({
    local: { connected: true, request: async () => ({}), subscribe: () => () => {} },
    desktop: { create: () => peer },
    isCloudHost: () => true,
    stoppedRead: createStoppedCloudAccess({ read: stoppedLists.read }),
  });
  const cloud = hosts.hostConnection('cloudzzzzzzzzzzzzzzsuqzjlw');
  let woke = 0;
  cloud.wake = async () => {
    woke += 1;
    if (wakes) { peer.state = 'ready'; for (const fn of [...listeners]) fn({ state: 'ready' }); }
    return wakes;
  };
  const router = createHostRouter({ localRequestHost: async () => ({}), hostConnections: hosts, wakeReadyLimitMs: 50 });
  // secrets.answerRequest は、頼みを出したホスト（イベントで覚える）にだけ送る。ほかの操作と同じ呼び方で試せるよう、頼みを 1 つ覚えさせておく
  router.recordEvent('cloudzzzzzzzzzzzzzzsuqzjlw', { type: 'permission', id: 'a1', secretRequest: { requestId: 'r1' } });
  const emit = state => { peer.state = state; for (const fn of [...listeners]) fn({ state }); };
  return { router, hosts, sent, peer, emit, get woke() { return woke; } };
}
const ARGS = { requestId: 'r1', channelId: 'c1' };
// 同じ op を呼び分ける書く op（whenStopped の backgroundWhen が引数で見分けるもの）: 人が押す形の引数と、裏で回す形の引数
const PRESSED = { 'channels.direct': { uid: 'u1' }, 'channels.nextActions': { consumeId: 'n1' } };
const BACKGROUND = { 'channels.direct': {}, 'channels.nextActions': { channelId: 'c1' } };

const fail = (promise) => promise.then(() => null, (error) => error);

export default async function (t) {
  // 画面から呼べる op 全部（registry）と、人が押す・開く呼び方の扱い（whenStopped の human 側）
  const uiOps = registry.list({ by: 'human', via: 'ui', local: true });
  const entries = uiOps.map((op) => [op.id, { kind: typeof op.whenStopped === 'string' ? op.whenStopped : op.whenStopped.human, whenStopped: op.whenStopped }]);
  const kinds = (kind) => entries.filter(([, entry]) => entry.kind === kind);
  // 裏の形・裏の読み取りがある op（whenStopped が { human, background, backgroundWhen } のもの）
  const split = entries.filter(([, entry]) => typeof entry.whenStopped === 'object');
  const forms = split.filter(([, entry]) => !entry.whenStopped.backgroundWhen.option);
  const backgroundReads = split.filter(([, entry]) => entry.whenStopped.backgroundWhen.option).map(([op]) => op);

  // ---- 起こす操作: 全部。起こせたら届く（1 回だけ起こす）・起こせなければ届かず cloud-stopped
  {
    const bad = [];
    for (const [op] of kinds('wake')) {
      for (const wakes of [true, false]) {
        const s = setup({ wakes });
        const error = await fail(s.router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', op, args: { ...ARGS, ...PRESSED[op] } }));
        const delivered = s.sent.some((x) => x.command === 'invoke' && x.args.op === op);
        const ok = s.woke === 1 && (wakes ? error === null && delivered : error?.state === 'cloud-stopped' && !delivered);
        if (!ok) bad.push(`${op}/${wakes ? '起こせる' : '起こせない'}`);
        s.hosts.closeAll();
      }
    }
    t.ok(`起こす操作 ${kinds('wake').length} 個: 止まっていれば 1 回起こして届ける・起きなければ届けない`, bad.length === 0, bad.slice(0, 8).join(' '));
  }

  // ---- 同じ書く op の裏の形（開いたとき・スレッドを開いたとき・修復）は起こさず、人が押す形は起こす
  {
    const bad = [];
    t.ok('裏の形の試験が、whenStopped の裏の形の op を全部覆う', forms.map(([op]) => op).sort().join() === Object.keys(BACKGROUND).sort().join(), forms.map(([op]) => op).join());
    for (const [op, { whenStopped }] of forms) {
      if (treatmentOf(whenStopped, BACKGROUND[op]) !== 'background' || treatmentOf(whenStopped, PRESSED[op]) !== 'wake') { bad.push(`${op}/見分けが合わない`); continue; }
      const idle = setup({ wakes: true });
      const error = await fail(idle.router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', op, args: { ...BACKGROUND[op] } }));
      if (!(idle.woke === 0 && idle.sent.length === 0 && error?.code === 'stopped-unavailable' && error.messageKey === 'stopped.background')) bad.push(`${op}/裏で起こした`);
      idle.hosts.closeAll();
      const pressed = setup({ wakes: true });
      const sent = await fail(pressed.router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', op, args: { ...ARGS, ...PRESSED[op] } }));
      if (!(pressed.woke === 1 && sent === null && pressed.sent.some((x) => x.args.op === op))) bad.push(`${op}/人が押しても起こさない`);
      pressed.hosts.closeAll();
    }
    t.ok(`裏の形 ${forms.length} 個: 起こさず messageKey つきで失敗・人が押す形は 1 回起こして届ける`, bad.length === 0, bad.join(' '));
  }

  // ---- 読む op の裏の読み取り（transport の options）: 起こさず、人が開いた読み取りは起こす
  {
    const bad = [];
    for (const op of backgroundReads) {
      const idle = setup({ wakes: true });
      const error = await fail(idle.router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', op, args: {} }, { background: true }));
      if (!(idle.woke === 0 && idle.sent.length === 0 && error?.code === 'stopped-unavailable' && error.messageKey === 'stopped.background')) bad.push(`${op}/裏で起こした`);
      idle.hosts.closeAll();
      const opened = setup({ wakes: true });
      const sent = await fail(opened.router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', op, args: {} }));
      if (!(opened.woke === 1 && sent === null && opened.sent.some((x) => x.args.op === op))) bad.push(`${op}/開いても起こさない`);
      opened.hosts.closeAll();
    }
    t.ok('todos.list・todoLists.list: options の裏の読み取りは起こさず、開いた読み取りは起こす', bad.length === 0, bad.join(' '));
  }

  // ---- 使えない操作: 起こさず、文言の鍵つきで失敗する
  {
    const bad = [];
    for (const [op] of kinds('unavailable')) {
      const s = setup({ wakes: true });
      const error = await fail(s.router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', op, args: { ...ARGS } }));
      if (!(s.woke === 0 && s.sent.length === 0 && error?.state === 'cloud-stopped' && error.code === 'stopped-unavailable' && error.messageKey === STOPPED_MESSAGE_KEYS.unavailable)) bad.push(op);
      s.hosts.closeAll();
    }
    t.ok(`使えない操作 ${kinds('unavailable').length} 個: 起こさず、messageKey つきで失敗する`, bad.length === 0, bad.slice(0, 8).join(' '));
  }

  // ---- 読める操作: 起こさない
  {
    const bad = [];
    for (const [op] of kinds('read')) {
      const s = setup({ wakes: true });
      const error = await fail(s.router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', op, args: { channelId: 'c1' } }));
      if (!(s.woke === 0 && s.sent.length === 0 && (error === null || error.code !== 'stopped-unavailable'))) bad.push(op);
      s.hosts.closeAll();
    }
    t.ok(`読める操作 ${kinds('read').length} 個: 起こさない・使えない失敗にもしない`, bad.length === 0, bad.slice(0, 8).join(' '));
  }

  // ---- 添付（命令）: 始めは人が押したときなので起こす。続きは始めを受けたホストへ（起きた後）
  for (const command of ['attachStart', 'uploadStart', 'attachImport']) {
    const s = setup({ wakes: true });
    const error = await fail(s.router.requestHost(command, { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', name: 'a.png', importId: 'i1' }));
    t.ok(`${command}: 止まったクラウドを起こして届ける`, error === null && s.woke === 1 && s.sent.some((x) => x.command === command), String(error?.code ?? error?.state));
    s.hosts.closeAll();
  }

  // ---- 添付・ファイルの HTTP: 人が押したときだけ起こす（wake を付けたとき）。付けなければ起こさず今までどおり失敗
  {
    const s = setup({ wakes: true });
    const auto = await fail(s.router.fetchForHost('cloudzzzzzzzzzzzzzzsuqzjlw', '/files/a.png'));
    t.ok('自動の表示（wake なし）は起こさず cloud-stopped', auto?.state === 'cloud-stopped' && s.woke === 0 && s.sent.length === 0);
    const pressed = await s.router.fetchForHost('cloudzzzzzzzzzzzzzzsuqzjlw', '/files/a.png', {}, { wake: true }).then((r) => r, (e) => e);
    t.ok('人が押した保存・プレビュー（wake あり）は起こしてから取る', pressed?.status === 200 && s.woke === 1 && s.sent.some((x) => x.http === '/files/a.png'));
    s.hosts.closeAll();
    const dead = setup({ wakes: false });
    const failed = await fail(dead.router.fetchForHost('cloudzzzzzzzzzzzzzzsuqzjlw', '/files/a.png', {}, { wake: true }));
    t.ok('起こせなかったときは cloud-stopped の失敗', failed?.state === 'cloud-stopped' && dead.woke === 1 && dead.sent.length === 0);
    dead.hosts.closeAll();
  }

  // ---- 自分のクラウド（Plus の土台）が止まっているとき: 書き込みは起こしてから届く・使えない操作は文言つきで失敗
  {
    const make = ({ wakes }) => {
      const subs = new Set();
      const plus = {
        connected: false, status: { state: 'cloud-stopped', host: { id: 'mine'.padEnd(26, 'z'), kind: 'cloud' } },
        subscribeStatus(fn) { subs.add(fn); return () => subs.delete(fn); },
        wakeCloud: async () => {
          plus.woke += 1;
          if (wakes) { plus.connected = true; plus.status = { state: 'ready', host: { id: 'mine'.padEnd(26, 'z'), kind: 'cloud' } }; for (const fn of [...subs]) fn(plus.status); }
          return wakes;
        },
        woke: 0, request: async () => ({}), subscribe: () => () => {},
      };
      const hosts = createHostConnections({ local: plus, plus, localHostId: 'mine'.padEnd(26, 'z'), stoppedRead: createStoppedCloudAccess({ read: stoppedLists.read }) });
      const delivered = [];
      const router = createHostRouter({ localHostId: () => 'mine'.padEnd(26, 'z'), hostConnections: hosts, wakeReadyLimitMs: 50,
        localRequestHost: async (command, payload) => { delivered.push({ command, payload }); return { ok: true }; } });
      return { plus, hosts, router, delivered };
    };
    const own = make({ wakes: true });
    const reacted = await fail(own.router.requestHost('invoke', { op: 'channels.react', args: { channelId: 'c1', postId: 'p1', emoji: 'x', on: true } }));
    t.ok('自分のクラウド: 反応は起こしてから届く', reacted === null && own.plus.woke === 1 && own.delivered.length === 1);
    own.hosts.closeAll();
    const stuck = make({ wakes: true });
    const searched = await fail(stuck.router.requestHost('invoke', { op: 'sessions.search', args: { query: 'a' } }));
    t.ok('自分のクラウド: 検索は起こさず、文言の鍵つきで失敗する', searched?.code === 'stopped-unavailable' && searched.messageKey === 'stopped.unavailable' && stuck.plus.woke === 0 && stuck.delivered.length === 0, String(searched?.code));
    stuck.hosts.closeAll();
  }

  // ---- 起動待ちの画像の取り込みを取りやめたら、起きても送らない
  {
    const { router, hosts, sent } = setup({ wakes: true });
    const hostId = 'cloudzzzzzzzzzzzzzzsuqzjlw';
    const cloud = hosts.hostConnection(hostId);
    const wake = cloud.wake;
    const started = Promise.withResolvers();
    const ready = Promise.withResolvers();
    cloud.wake = async () => { started.resolve(); await ready.promise; return wake(); };
    const importing = fail(router.requestHost('attachImport', { hostId, name: 'a.png', importId: 'i1' }));
    await started.promise;
    await fail(router.requestHost('attachImportCancel', { importId: 'i1' }));
    ready.resolve();
    const error = await importing;
    t.ok('起動待ちの間に取りやめた画像の取り込みは、起きても送らない',
      error?.code === 'cancelled' && !sent.some(x => x.command === 'attachImport'), error?.code);
    hosts.closeAll();
  }

  // ---- 起こした後、端末の線の張り直しで一度 offline に落ちても、ready まで待って届ける
  {
    const { router, hosts, sent, emit } = setup({ wakes: false });
    const hostId = 'cloudzzzzzzzzzzzzzzsuqzjlw';
    const cloud = hosts.hostConnection(hostId);
    let woke = 0;
    cloud.wake = async () => {
      woke += 1;
      emit('connecting');
      setTimeout(() => emit('offline'), 0);
      setTimeout(() => emit('ready'), 10);
      return true;
    };
    const error = await fail(router.requestHost('sendMessage', { hostId, sessionId: 's1', text: 'hello' }));
    t.ok('起こした後の張り直し（connecting → offline → ready）を待って、送りは 1 回届く',
      error === null && woke === 1 && sent.filter(x => x.command === 'sendMessage').length === 1,
      JSON.stringify({ error: error && { state: error.state, code: error.code }, woke, sent }));
    hosts.closeAll();
  }
}
