import { WebSocket } from 'ws';
import { checkScreencastSharp } from '../lib/screencast-sharp.mjs';
import { checkScreencastRecovery } from '../lib/screencast-recovery.mjs';
import { startFakeChrome } from '../lib/fake-chrome.mjs';
import { fakeChromeOs } from '../lib/fake-chrome-os.mjs';
import { createChromeConnection } from '../../core/chrome/connection.mjs';
import { createChromeRelay } from '../../core/chrome/relay.mjs';
import { createChromeScreencast, chromeScreencastSettings } from '../../core/chrome/screencast.mjs';
import { createScreencastHub, screencastCommand } from '../../core/browser-screencast.mjs';

export const name = 'chrome-screencast';
export const title = 'Chrome の窓の映像: 今のタブへの付け外し・ack の間引き・見る人がいなくなったら止めて focus emulation を外す（ターンの分は残す）・タブが替わったら付け替える・撮影を断つ間は流さない・固定とタブの列';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) return false;
    await sleep(10);
  }
  return true;
}

/** 操作を始める前の通知の数（from）以降に届いた、いちばん新しい state が条件を満たすか（過去の通知や、途中の別の state では通さない） */
function latestStateSince(messages, from, check) {
  const last = messages.slice(from).filter(m => m.type === 'state').at(-1);
  return last !== undefined && check(last.state);
}

function agent(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const waiting = new Map();
    let next = 0;
    ws.on('message', data => { const msg = JSON.parse(data.toString()); if (msg.id !== undefined) { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); } });
    ws.once('open', () => resolve({
      cmd(method, params = {}, sessionId) {
        const id = ++next;
        return new Promise(done => { waiting.set(id, done); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
      },
      close() { ws.close(); },
    }));
    ws.once('error', reject);
  });
}

async function rig() {
  const chrome = await startFakeChrome({ permission: 'auto' });
  const os_ = fakeChromeOs({ chrome });
  const conn = createChromeConnection({ locate: { browser: 'chrome', userDataDir: chrome.userDataDir }, os: os_, pollMs: 20 });
  const relay = createChromeRelay({ connection: conn, os: os_, locate: { browser: 'chrome', userDataDir: chrome.userDataDir, custom: true } });
  return { chrome, conn, relay, fake: chrome.browser, async stop() { relay.close(); await conn.close(); await chrome.stop(); } };
}

export default async function (t) {
  // ---- 設定の丸め ----
  {
    const s = chromeScreencastSettings({ width: 480, height: 320, scale: 2, quality: 55 });
    t.ok('設定: 表示の大きさ × 倍率が最大のフレームの大きさ（上限 1920）', s.maxWidth === 960 && s.maxHeight === 640 && s.quality === 55, JSON.stringify(s));
    const big = chromeScreencastSettings({ width: 5000, height: 10, scale: 9, quality: 999 });
    t.ok('設定: 大きすぎる・小さすぎる値は範囲に丸める', big.maxWidth === 1920 && big.maxHeight === 200 && big.quality === 80, JSON.stringify(big));
  }

  await checkScreencastSharp(createScreencastHub, t);
  await checkScreencastRecovery(createChromeScreencast, createScreencastHub, t);

  const r = await rig();
  let a1 = null;
  try {
    const { relay, fake } = r;
    const url = await relay.endpoint('s1');   // ターンの始まり（focus emulation をターンの間は保つ）
    a1 = await agent(url);
    const first = (await a1.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;
    const sid1 = (await a1.cmd('Target.attachToTarget', { targetId: first, flatten: true })).result.sessionId;
    await a1.cmd('Runtime.evaluate', { expression: '1' }, sid1);
    const windowOf = targetId => fake.targets().find(x => x.targetId === targetId)?.windowId;
    const sessionsOf = targetId => fake.sessions().filter(s => s.targetId === targetId);
    await until(() => fake.focusEmulated(first));

    t.ok('relay.view: 窓のある会話・今のタブ・タブの一覧（URL・題は載せない）', JSON.stringify(relay.view.sessions()) === '["s1"]' && relay.view.current('s1') === first
      && JSON.stringify(relay.view.tabs('s1')) === JSON.stringify([{ targetId: first, windowId: windowOf(first) }]) && relay.view.summary('s1').operating === true);
    t.ok('relay.view: 窓の無い会話は空', relay.view.summary('nobody').tabs === 0 && relay.view.current('nobody') === null && relay.view.tabs('nobody').length === 0);

    const bridge = createChromeScreencast({ host: relay.view, relay });
    const hub = createScreencastHub({ bridge, source: 'chrome' });
    const messages = [];
    const client = { send: message => messages.push(message) };

    // ---- 窓の無い会話は見られない ----
    {
      const refused = await hub.watch(client, 'nobody', { width: 400, height: 300 }).then(() => null, error => error.message);
      t.ok('窓の無い会話を見始めると no-window で断る（セッションは付けない）', refused === 'no-window' && hub.sessions().length === 0, String(refused));
    }

    // ---- 見始める: 今のタブに自分のセッション + focus emulation + screencast ----
    const before = sessionsOf(first).length;
    const watched = await hub.watch(client, 's1', { width: 480, height: 320, scale: 2 });
    t.ok('見始めると、今のタブに中継自身のセッションを付けて screencast を始める（最初は段 3: 大きさ 0.67・画質 55）',
      watched.tabId === first && fake.screencasting(first) && fake.screencastParams(first)?.maxWidth === Math.round(480 * 2 * 0.67) && fake.screencastParams(first)?.maxHeight === Math.round(320 * 2 * 0.67) && fake.screencastParams(first)?.quality === 55,
      JSON.stringify([watched, fake.screencastParams(first)]));
    const view = fake.sessions().find(s => s.targetId === first && s.screencast);
    t.ok('映像のセッションと入力の口のセッションは、エージェントのセッションとも、focus emulation を持つ中継のセッションとも別（映像のセッションは focus emulation を触らない）',
      sessionsOf(first).length === before + 2 && !!view && view.id !== sid1 && !view.fe && sessionsOf(first).filter(s => s.fe).length === 1 && fake.focusEmulated(first));
    t.ok('state: 操作中の印・タブ数・撮影を断っていない・タブの並びと題（URL は載せない）', Number.isSafeInteger(watched.state.sequence) && JSON.stringify(watched.state) === JSON.stringify({ sequence: watched.state.sequence, tabId: first, agent: true, suspended: false, tabs: 1, pinnedWindowId: null, pinnedTabId: null,
      agentTabId: first, list: [{ tabId: first, windowId: windowOf(first), title: 'about:blank' }] }) && !JSON.stringify(watched.state).includes('url'), JSON.stringify(watched.state));

    // ---- フレームと ack（撮影元へはすぐ返し、見る人ごとに返事ごとの 1 枚）----
    const frameId = fake.screencastFrame(first);
    await until(() => messages.some(m => m.type === 'frame'));
    const frame = messages.find(m => m.type === 'frame');
    t.ok('フレームは印（mark）の直後に source: chrome の screencast メッセージで端末へ（metadata に大きさ）',
      frame?.kind === 'screencast' && frame.source === 'chrome' && frame.sessionId === 's1' && frame.data === 'QUJD' && frame.metadata.deviceWidth === 1100
      && messages[messages.indexOf(frame) - 1]?.type === 'mark' && messages[messages.indexOf(frame) - 1]?.seq === frame.seq, JSON.stringify(frame));
    t.ok('見る人の返事を待たず、届いたらすぐ Chrome へ ack を返す（映像のセッションから）',
      await until(() => r.chrome.calls.some(c => c.method === 'Page.screencastFrameAck' && c.params.sessionId === frameId && c.sessionId === view.id)),
      JSON.stringify({ calls: r.chrome.calls.filter(c => c.method === 'Page.screencastFrameAck'), view: view?.id, frameId }));
    const slow = fake.screencastFrame(first, { data:'REVG' });
    await sleep(100);
    t.ok('見る人の返事を待つ間に届いたフレームは最新で上書き（まだ 1 枚だけ届いている）', messages.filter(m => m.type === 'frame').length === 1);
    hub.received(client, 's1', frame.seq, { mark: true });
    hub.received(client, 's1', frame.seq);
    t.ok('返事（印 → フレーム）のあとは、そのときの最新の 1 枚をすぐ送る', await until(() => messages.filter(m => m.type === 'frame').length === 2));

    // ---- 今のタブが替わったら付け替える ----
    const second = (await a1.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;
    t.ok('エージェントが新しいタブを開くと、映像はそのタブへ付け替わる（前のタブの screencast と映像のセッションは外れる）',
      await until(() => fake.screencasting(second) && !fake.screencasting(first)) && !sessionsOf(first).some(s => s.id === view.id), JSON.stringify(fake.sessions()));
    t.ok('付け替わった state に新しいタブ・タブ数が載る',
      await until(() => messages.some(m => m.type === 'state' && m.state.tabId === second && m.state.tabs === 2)));
    const sid2 = (await a1.cmd('Target.attachToTarget', { targetId: second, flatten: true })).result.sessionId;
    await a1.cmd('Runtime.evaluate', { expression: '1' }, sid1);
    t.ok('エージェントが前のタブにコマンドを送ると、映像はそこへ戻る（今のタブ = 最後にコマンドを送ったタブ）', await until(() => fake.screencasting(first) && !fake.screencasting(second)));
    const frameAfter = fake.screencastFrame(first, { data:'R0hJ' });
    hub.received(client, 's1', messages.filter(m => m.type === 'frame').at(-1).seq, { mark: true });
    hub.received(client, 's1', messages.filter(m => m.type === 'frame').at(-1).seq);
    t.ok('付け替えた先でフレームが流れる', frameAfter !== null && await until(() => messages.filter(m => m.type === 'frame').length === 3));
    void sid2;

    // ---- 撮影を断つ（第 6 段の「あなたが操作中」）----
    {
      const frames = messages.filter(m => m.type === 'frame').length;
      await bridge.suspend('s1');
      t.ok('suspend: screencast を止めて映像のセッションを外す（フレームを撮らない）。ターンの間は focus emulation は残る（エージェントの操作は続く）',
        !fake.screencasting(first) && !fake.sessions().some(s => s.targetId === first && s.id === view.id) && fake.screencastFrame(first) === null && fake.focusEmulated(first));
      t.ok('suspend: 見ている端末へ state.suspended を送る', await until(() => messages.some(m => m.type === 'state' && m.state.suspended === true)));
      t.ok('suspend 中はフレームを流さない', messages.filter(m => m.type === 'frame').length === frames);
      await bridge.resume('s1');
      t.ok('resume: screencast を始め直し、state.suspended を戻す', await until(() => fake.screencasting(first)) && await until(() => messages.filter(m => m.type === 'state').at(-1)?.state.suspended === false));
      const other = windowOf(second);
      await bridge.suspend('s1', other);
      t.ok('窓を指して断つと、今のタブがその窓でなければ止めない', fake.screencasting(first));
      await bridge.suspend('s1', windowOf(first));
      t.ok('窓を指して断つと、今のタブがその窓なら止める', await until(() => !fake.screencasting(first)));
      await bridge.resume('s1', windowOf(first)); await bridge.resume('s1', other);
      t.ok('窓ごとの断りを戻すと始め直す', await until(() => fake.screencasting(first)) && !bridge.isSuspended('s1', windowOf(first)));
    }

    // ---- 操作中の印 ----
    {
      const states = messages.length;
      relay.endTurn('s1');
      t.ok('ターンが終わると、state の操作中（agent）が false になる', await until(() => messages.slice(states).some(m => m.type === 'state' && m.state.agent === false)));
      await sleep(100);
      t.ok('ターンが終わっても、映像を見ている間は focus emulation も screencast も残る（ターンの分を外しても映像の分は外れない）', fake.focusEmulated(first) && fake.screencasting(first));
      await bridge.suspend('s1');
      t.ok('ターンが無ければ、撮影を断つと focus emulation も外れる（隠れた窓のページは描かれない）', await until(() => !fake.focusEmulated(first) && !fake.screencasting(first)));
      await bridge.resume('s1');
      t.ok('撮影を戻すと、focus emulation と screencast を付け直す', await until(() => fake.focusEmulated(first) && fake.screencasting(first)));
    }

    // ---- focus emulation の理由: ターン + 映像 ----
    {
      // ターンが終わった: 映像だけが focus emulation を保つ
      t.ok('ターンの外では、映像を見ている間だけ focus emulation が付いている', await until(() => fake.focusEmulated(first)));
      await hub.unwatch(client, 's1');
      t.ok('見る人がいなくなると、screencast を止めて映像のセッションを外す（ターンも無いので focus emulation も外れる）',
        await until(() => !fake.screencasting(first) && !fake.focusEmulated(first)) && !fake.sessions().some(s => s.id === view.id), JSON.stringify(fake.sessions()));
      t.ok('見る人がいなくなった会話は、ハブも手放す', hub.sessions().length === 0);
      // ターンの間に見て、やめる: ターンの分は残る
      await relay.endpoint('s1');
      await until(() => fake.focusEmulated(first));
      const reopened = await hub.watch(client, 's1', { width: 400, height: 300 });
      const sequences = messages.filter(m => m.type === 'state').map(m => m.state.sequence);
      t.ok('状態通知と開始応答の順番の番号は、タブ移動・停止・再開をまたいで増える', sequences.length > 3
        && sequences.every((seq, index) => Number.isSafeInteger(seq) && (!index || seq > sequences[index - 1]))
        && reopened.state.sequence > watched.state.sequence && reopened.state.sequence >= sequences.at(-1));
      await hub.unwatch(client, 's1');
      await sleep(100);
      t.ok('ターンの間に見てやめても、ターンの分の focus emulation は残る（理由を数える）', fake.focusEmulated(first) && !fake.screencasting(first));
      relay.endTurn('s1');
      t.ok('ターンが終わると、どちらの理由も無いので外れる', await until(() => !fake.focusEmulated(first)));
    }

    // ---- WS のコマンド: ホストの画面からも見られる。移動のコマンドは無い ----
    {
      const host = { hub, bridge };
      const run = (command, args) => screencastCommand({ command, args: { sessionId: 's1', source: 'chrome', ...args }, chrome: host, client });
      t.ok('ホストの画面からも Chrome の窓の映像を見始められる', (await run('browserScreencast', { width: 400, height: 300 })).ok === true);
      t.ok('移動のコマンドは無い（unknown。移動はアドレスバーの chromeNavigate）', (await run('browserScreencastNav', { action: 'reload' })).code === 'unknown');
      const nobody = await screencastCommand({ command: 'browserScreencast', args: { sessionId: 'nobody', source: 'chrome' }, chrome: host, client });
      t.ok('窓の無い会話は code: no-window', nobody.ok === false && nobody.code === 'no-window', JSON.stringify(nobody));
      t.ok('Chrome の窓の映像が無いホスト（chrome が null）では unavailable', (await screencastCommand({ command: 'browserScreencast', args: { sessionId: 's1', source: 'chrome' }, chrome: null, client })).code === 'unavailable');
      t.ok('source なし（内蔵ブラウザーの映像）はもう無い（unavailable）', (await screencastCommand({ command: 'browserScreencast', args: { sessionId: 's1' }, chrome: host, client })).code === 'unavailable');
      t.ok('停止も ack も source で選ぶ', (await run('browserScreencastStop', {})).ok === true && (await run('browserScreencastAck', { seq: 1 })).ok === true);
      await sleep(50);
    }

    // ---- 窓が閉じられた: ended ----
    {
      await hub.watch(client, 's1', { width: 400, height: 300 });
      const n = messages.length;
      fake.closeWindow(windowOf(first)); fake.closeWindow(windowOf(second));
      t.ok('窓のタブがすべて無くなると、ended(closed) を端末へ送ってハブも手放す', await until(() => messages.slice(n).some(m => m.type === 'ended' && m.reason === 'closed' && m.source === 'chrome')) && hub.sessions().length === 0);
    }

    // ---- Chrome が閉じた（接続が切れた）: ended ----
    {
      await relay.endpoint('s1');
      const third = (await a1.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;
      await hub.watch(client, 's1', { width: 400, height: 300 });
      t.ok('窓を開き直せば、また見られる', fake.screencasting(third) || await until(() => fake.screencasting(third)));
      const n = messages.length;
      await r.chrome.turnOff();
      t.ok('Chrome との接続が切れると、ended(closed) を端末へ送る', await until(() => messages.slice(n).some(m => m.type === 'ended' && m.reason === 'closed')));
    }
    // ページの大きさは、見る・止める・付け替える・断つ・切れる、のどれでも触らない（変えると AI の snapshot・クリックの座標が古い画面のものになるため）
    t.ok('見る・止める・付け替える・断つ・切れる — ページの大きさを触る呼び出し（override・戻す口・中身の大きさ）は一度も無い',
      !r.chrome.calls.some(c => /^(Emulation\.(set|clear)DeviceMetricsOverride|Browser\.setContentsSize)$/.test(c.method)),
      JSON.stringify(r.chrome.calls.filter(c => /^(Emulation\.|Browser\.setContentsSize)/.test(c.method)).map(c => c.method)));
    bridge.close();
  } finally {
    a1?.close();
    await r.stop();
  }
  await scenarios(t);
}

/** ターンの無い会話 s1 に窓のタブが 1 つあり、まだ誰も見ていない状態（focus emulation はどの理由も無いので外れている） */
async function fresh() {
  const r = await rig();
  const a = await agent(await r.relay.endpoint('s1'));
  const tab = (await a.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;
  r.relay.endTurn('s1');
  await until(() => !r.fake.focusEmulated(tab));
  const bridge = createChromeScreencast({ host: r.relay.view, relay: r.relay });
  const hub = createScreencastHub({ bridge, source: 'chrome' });
  const messages = [];
  const client = { send: message => messages.push(message) };
  return { r, a, tab, bridge, hub, messages, client, fake: r.fake, async done() { bridge.close(); a.close(); await r.stop(); } };
}
const size = { width: 400, height: 300 };

/** 見直しの指摘（第 5 段）の競合・後始末。それぞれ別の偽の Chrome で流す */
async function scenarios(t) {
  // ---- 1. 閉じてすぐ開き直しても、focus emulation は外れない（古い見張りの「手放す」が新しい見張りの理由を消さない）----
  {
    const x = await fresh();
    try {
      await x.hub.watch(x.client, 's1', size);
      let bad = 0;
      for (let i = 0; i < 6; i++) {
        const off = x.hub.unwatch(x.client, 's1');
        const on = x.hub.watch(x.client, 's1', size);   // 待たずに続けて呼ぶ（Stop と Start が続けて届く）
        await Promise.all([off, on]);
        await sleep(30);
        if (!(x.fake.screencasting(x.tab) && x.fake.focusEmulated(x.tab))) bad++;
      }
      t.ok('閉じてすぐ開き直す（Stop → Start を待たずに 6 回）と、映像も focus emulation も残る', bad === 0, `${bad} 回、外れた`);
      await x.hub.unwatch(x.client, 's1');
      t.ok('最後に閉じれば、どちらも外れる', await until(() => !x.fake.screencasting(x.tab) && !x.fake.focusEmulated(x.tab)));
    } finally { await x.done(); }
  }

  // ---- 2. 会話の id が替わる（rebind）・会話を消す（forget）と、映像の理由が残らない ----
  {
    const x = await fresh();
    try {
      await x.hub.watch(x.client, 's1', size);
      t.ok('（前提）見ている間は focus emulation が付いている', x.fake.focusEmulated(x.tab));
      x.r.relay.rebind('s1', 's9');
      t.ok('rebind: 映像は ended(closed) になり、focus emulation も外れる（理由が古い id に取り残されない）',
        await until(() => x.messages.some(m => m.type === 'ended' && m.reason === 'closed')) && await until(() => !x.fake.focusEmulated(x.tab) && !x.fake.screencasting(x.tab)),
        JSON.stringify(x.fake.sessions()));
    } finally { await x.done(); }
    const y = await fresh();
    try {
      await y.hub.watch(y.client, 's1', size);
      y.r.relay.forget('s1');
      t.ok('forget: 映像は ended(closed) になり、focus emulation が外れる', await until(() => y.messages.some(m => m.type === 'ended')) && await until(() => !y.fake.focusEmulated(y.tab) && !y.fake.screencasting(y.tab)));
    } finally { await y.done(); }
  }

  // ---- 3. Chrome の側で映像のセッションが外れた: 付け直し、理由は 1 つのまま ----
  {
    const x = await fresh();
    try {
      await x.hub.watch(x.client, 's1', size);
      const old = x.fake.sessions().find(s => s.screencast);
      x.fake.detachSession(old.id);
      t.ok('Chrome の側で映像のセッションが外れても、タブが残っていれば付け直して映像を続ける（focus emulation も付いたまま）',
        await until(() => x.fake.sessions().some(s => s.screencast && s.id !== old.id) && x.fake.focusEmulated(x.tab)), JSON.stringify(x.fake.sessions()));
      await x.hub.unwatch(x.client, 's1');
      t.ok('付け直した後でも、見るのをやめれば全部外れる（理由が重ならない）', await until(() => !x.fake.focusEmulated(x.tab) && !x.fake.screencasting(x.tab)));
    } finally { await x.done(); }
  }

  // ---- 4. 撮影を断つ ----
  {
    const x = await fresh();
    try {
      // 見る前に断つ: 付けない・state.suspended が立つ・focus emulation は付けない
      await x.bridge.suspend('s1');
      const watched = await x.hub.watch(x.client, 's1', size);
      t.ok('見る前に断っていると、見始めても screencast を付けず、state.suspended が立つ（focus emulation も付けない）',
        watched.state?.suspended === true && !x.fake.screencasting(x.tab) && !x.fake.focusEmulated(x.tab), JSON.stringify(watched));
      await x.bridge.resume('s1');
      t.ok('戻すと始まる', await until(() => x.fake.screencasting(x.tab) && x.fake.focusEmulated(x.tab)));
      await x.hub.unwatch(x.client, 's1');
    } finally { await x.done(); }
    const y = await fresh();
    try {
      y.fake.delayScreencastStart(300);   // 開始の応答が遅い（その間は順番待ちの中）
      // 付ける途中で断つ: 断った後のフレームは流れない（順番待ちが終わる前でも）
      const watching = y.hub.watch(y.client, 's1', size);
      await until(() => y.fake.screencasting(y.tab));
      const n = y.messages.filter(m => m.type === 'frame').length;
      const pending = y.bridge.suspend('s1');   // 呼んだ時に同期で効く
      const sent = y.fake.screencastFrame(y.tab);   // 外す処理が終わる前（セッションはまだある）に Chrome がフレームを送った
      await Promise.all([watching, pending]);
      await sleep(100);
      t.ok('断った後に届いたフレームは、付け替え・開始の順番待ちの中でも流さない', sent !== null && y.messages.filter(m => m.type === 'frame').length === n, `${y.messages.filter(m => m.type === 'frame').length - n} 枚`);
      t.ok('断ったら screencast は止まる', await until(() => !y.fake.screencasting(y.tab)));
      await y.hub.unwatch(y.client, 's1');
    } finally { await y.done(); }
    const z = await fresh();
    try {
      // 断りは会話の寿命と結ぶ
      await z.bridge.suspend('s1'); await z.bridge.suspend('s1', 77);
      await z.bridge.resume('s1');
      t.ok('窓を指さない resume は、その会話の窓ごとの断りも全部外す', !z.bridge.isSuspended('s1') && !z.bridge.isSuspended('s1', 77));
      await z.bridge.suspend('s1'); await z.bridge.suspend('s1', 77);
      z.r.relay.rebind('s1', 's9');
      t.ok('rebind: 断りは新しい id へ付け替わる（古い id には残らない）', z.bridge.isSuspended('s9') && z.bridge.isSuspended('s9', 77) && !z.bridge.isSuspended('s1') && !z.bridge.isSuspended('s1', 77));
      z.r.relay.forget('s9');
      t.ok('forget: 断りも消える（会話が無くなったのに断りだけが残らない）', !z.bridge.isSuspended('s9') && !z.bridge.isSuspended('s9', 77));
    } finally { await z.done(); }
    const w = await fresh();
    try {
      await w.bridge.suspend('s1');
      await w.r.chrome.turnOff();
      t.ok('Chrome との接続が切れると、断りも消える', await until(() => !w.bridge.isSuspended('s1')));
    } finally { await w.done(); }
  }

  // ---- 5. 映すウィンドウの固定（右パネルの番号チップ）----
  {
    const x = await fresh();
    try {
      const pins = [];
      x.bridge.onPin((sessionId, windowId) => pins.push([sessionId, windowId]));
      const second = (await x.a.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;   // タブごとに窓が分かれる
      const sidSecond = (await x.a.cmd('Target.attachToTarget', { targetId: second, flatten: true })).result.sessionId;
      const winOf = id => x.fake.targets().find(target => target.targetId === id)?.windowId;
      const w1 = winOf(x.tab), w2 = winOf(second);
      const refusedFirst = await x.bridge.request('pin', 's1', { windowId: w1 }).then(() => null, error => error.message);
      t.ok('（前提）窓が 2 つある。見ていない間は固定できない（not-watching）', w1 !== w2 && refusedFirst === 'not-watching', `${w1} ${w2} ${refusedFirst}`);
      await x.a.cmd('Runtime.evaluate', { expression: '1' }, sidSecond);   // 最後に触れたのは新しい窓
      await x.hub.watch(x.client, 's1', size);
      t.ok('固定しない間は、エージェントが最後に触れたタブ（新しい窓）を映す', await until(() => x.fake.screencasting(second) && !x.fake.screencasting(x.tab)));

      const beforePin = x.messages.length;   // 固定する前までの通知では通さない
      const pinned = await x.bridge.request('pin', 's1', { windowId: w1 });
      t.ok('固定すると、そのウィンドウのタブへ付け替わる。state と応答に pinnedWindowId が載る',
        pinned.pinnedWindowId === w1 && await until(() => x.fake.screencasting(x.tab) && !x.fake.screencasting(second) && x.bridge.pinned('s1') === w1
          && latestStateSince(x.messages, beforePin, s => s.pinnedWindowId === w1 && s.tabId === x.tab)), JSON.stringify(pinned));
      t.ok('固定の変化を onPin で知らせる', JSON.stringify(pins) === JSON.stringify([['s1', w1]]), JSON.stringify(pins));

      await x.a.cmd('Runtime.evaluate', { expression: '1' }, sidSecond);   // エージェントが別のウィンドウへ移る
      await sleep(150);
      t.ok('固定の間は、エージェントが別のウィンドウへ移っても映像は動かない（エージェントの宛先は変わらない）',
        x.fake.screencasting(x.tab) && !x.fake.screencasting(second) && x.r.relay.view.current('s1') === second);
      t.ok('同じウィンドウを重ねて固定しても通知は増えない', (await x.bridge.request('pin', 's1', { windowId: w1 })).pinnedWindowId === w1 && pins.length === 1);

      const unpinned = await x.bridge.request('pin', 's1', { windowId: null });
      t.ok('解くと、エージェントが最後に触れたウィンドウへ戻る（pinnedWindowId は null）',
        unpinned.pinnedWindowId === null && await until(() => x.fake.screencasting(second) && !x.fake.screencasting(x.tab)) && x.bridge.pinned('s1') === null && pins.at(-1)[1] === null, JSON.stringify(pins));

      const missing = await x.bridge.request('pin', 's1', { windowId: 99999 }).then(() => null, error => error.message);
      t.ok('存在しないウィンドウは固定できない（no-window）', missing === 'no-window');

      // 固定したウィンドウが閉じたら解けて、追う側へ戻る
      await x.bridge.request('pin', 's1', { windowId: w1 });
      await until(() => x.fake.screencasting(x.tab));
      const before = pins.length;
      x.fake.closeWindow(w1);
      t.ok('固定したウィンドウが閉じたら固定が解け、残ったウィンドウを映す（onPin も届く）',
        await until(() => x.bridge.pinned('s1') === null && x.fake.screencasting(second)) && pins.length > before && pins.at(-1)[1] === null, JSON.stringify(pins));

      // 「PC で操作する」の間（映像を止めている）は切り替えない。戻せば切り替えられる
      await x.bridge.suspend('s1');
      const operating = await x.bridge.request('pin', 's1', { windowId: w2 }).then(() => null, error => error.message);
      t.ok('「PC で操作する」の間（撮影を断っている）は切り替えを断る（operating）', operating === 'operating', String(operating));
      await x.bridge.resume('s1');
      const resumed = await x.bridge.request('pin', 's1', { windowId: w2 }).then(result => result.pinnedWindowId, error => error.message);
      t.ok('断りを戻せば切り替えられる', resumed === w2, String(resumed));
      await x.bridge.request('pin', 's1', { windowId: null });

      // 見るのをやめれば固定も消える（パネルを閉じる = 次に開くと追う側から）
      await x.bridge.request('pin', 's1', { windowId: w2 });
      await x.hub.unwatch(x.client, 's1');
      t.ok('見るのをやめると固定が消える', x.bridge.pinned('s1') === null && pins.at(-1)[1] === null);
      await x.hub.watch(x.client, 's1', size);
      t.ok('開き直すと、固定のない追う側から始まる', x.bridge.pinned('s1') === null);
      await x.hub.unwatch(x.client, 's1');
    } finally { await x.done(); }
  }

  // ---- 6. タブの列: タブの固定・題・人が操作しているタブから開いたタブへ移る・閉じたら開いた元へ戻る ----
  {
    const x = await fresh();
    try {
      const w1 = x.fake.targets().find(target => target.targetId === x.tab)?.windowId;
      const shop = x.fake.windowOpen(x.tab, 'https://shop.example/');   // 同じ窓の 2 つ目のタブ（エージェントは触れていない）
      await until(() => x.r.relay.view.items('s1').some(item => item.targetId === shop && item.title === 'shop.example/' && item.windowId === w1));
      t.ok('relay.view.items: タブの並び・題・窓・開いた元（URL は載せない）',
        JSON.stringify(x.r.relay.view.items('s1')) === JSON.stringify([{ targetId: x.tab, windowId: w1, title: 'about:blank', openerId: null }, { targetId: shop, windowId: w1, title: 'shop.example/', openerId: x.tab }]), JSON.stringify(x.r.relay.view.items('s1')));
      await x.hub.watch(x.client, 's1', size);
      t.ok('AI のタブから開いたタブへは移らない', await until(() => x.fake.screencasting(x.tab)) && !x.fake.screencasting(shop));

      const pinnedTab = await x.bridge.request('pin', 's1', { windowId: null, tabId: shop });
      t.ok('タブを固定すると、そのタブへ付け替わる（pinnedTabId・pinnedWindowId が載る）',
        pinnedTab.pinnedTabId === shop && pinnedTab.pinnedWindowId === w1 && await until(() => x.fake.screencasting(shop) && !x.fake.screencasting(x.tab)), JSON.stringify(pinnedTab));
      t.ok('タブの固定は状態の list・pinnedTabId で見ている端末へ届く', await until(() => x.messages.some(m => m.type === 'state' && m.state.pinnedTabId === shop && m.state.list.length === 2)));
      const noTab = await x.bridge.request('pin', 's1', { windowId: null, tabId: 'NOPE' }).then(() => null, error => error.message);
      t.ok('存在しないタブは固定できない（no-tab）', noTab === 'no-tab');
      const n = x.messages.length;
      x.fake.navigateUser(shop, 'https://shop.example/cart');
      t.ok('タブの題が替わると、状態を送り直す', await until(() => x.messages.slice(n).some(m => m.type === 'state' && m.state.list.find(item => item.tabId === shop)?.title === 'shop.example/cart')));

      // 人がタブに触る: そのタブでページが開いたタブへ移り、閉じたら開いた元へ戻る
      await x.bridge.request('pin', 's1', { windowId: null });
      await until(() => x.fake.screencasting(x.tab));
      x.r.relay.unify.tabHolder.touch({ sessionId: 's1', targetId: x.tab, by: 'device', viewport: { width: 400, height: 300, scale: 1 } });
      const google = x.fake.windowOpen(x.tab, 'https://accounts.example/');
      t.ok('人が操作しているタブからページが開いたタブへ、映像が移る（自動の固定）',
        await until(() => x.fake.screencasting(google) && !x.fake.screencasting(x.tab)) && await until(() => x.messages.some(m => m.type === 'state' && m.state.tabId === google && m.state.pinnedTabId === google)));
      const popup = x.fake.windowOpen(google, 'https://popup.example/', { popup: true });
      t.ok('自動で移ったタブがさらに別窓のポップアップを開くと、そちらへ移る', await until(() => x.fake.screencasting(popup)) && await until(() => x.bridge.pinned('s1') === x.fake.targets().find(target => target.targetId === popup)?.windowId));
      x.fake.closeTab(popup);
      t.ok('ポップアップが閉じたら、開いた元のタブへ戻る', await until(() => x.fake.screencasting(google) && x.bridge.pinned('s1') === w1));
      const beforeClose = x.messages.length;   // 閉じる前までの通知（固定中の state など）では通さない
      x.fake.closeTab(google);
      t.ok('自動で移ったタブが閉じたら、その前（エージェントを追う）へ戻る',
        await until(() => x.fake.screencasting(x.tab) && x.bridge.pinned('s1') === null
          && latestStateSince(x.messages, beforeClose, s => s.tabId === x.tab && s.pinnedTabId === null && s.pinnedWindowId === null)));   // 閉じた後のいちばん新しい state が、追う側へ戻ったものになるまで

      // AI に戻した後は、開いたタブへ移らない
      x.r.relay.unify.tabHolder.releaseAll('s1');
      const later = x.fake.windowOpen(x.tab, 'https://later.example/');
      await until(() => x.r.relay.view.items('s1').some(item => item.targetId === later));
      await sleep(100);
      t.ok('AI に戻したタブから開いたタブへは移らない', x.fake.screencasting(x.tab) && !x.fake.screencasting(later) && x.bridge.pinned('s1') === null);
      await x.hub.unwatch(x.client, 's1');
      t.ok('人が触る・AI に戻す・見るのをやめる — ページの大きさを触る呼び出しは一度も無い',
        !x.r.chrome.calls.some(c => /^(Emulation\.(set|clear)DeviceMetricsOverride|Browser\.setContentsSize)$/.test(c.method)),
        JSON.stringify(x.r.chrome.calls.filter(c => /^(Emulation\.|Browser\.setContentsSize)/.test(c.method)).map(c => c.method)));
    } finally { await x.done(); }
  }
}
