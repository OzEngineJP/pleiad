// 右パネルの別ウィンドウ（docs/specs/web.md「右パネルの別ウィンドウ」）の、窓を作らずに確かめられる部分。
//   - メインと別ウィンドウのやり取り（web/panel-window-link.mjs）: hello・select・open の順番待ち・dock / closed で持ち物を持ち帰る・
//     読み直したメインのつなぎ直し・主プロセスの「窓が消えた」の控え
//   - メインの側の出し分け（web/panel-window-main.mjs）: ボタンを出す画面・開く頼みを別ウィンドウへ回す条件
//   - 見出しのボタンの並び（web/side-panel.mjs の withWindowButton）
//   - ページのタブの持ち物（web/page-tabs.mjs の snapshot / restore）
//   - 画面とサーバーの約束の版（web/panel-window.mjs の PROTOCOL）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPanelWindowHost, createPanelWindowGuest, isPairId, newPairId, panelWindowUrl, PANEL_WINDOW_STORE } from '../../web/panel-window-link.mjs';
import { withWindowButton } from '../../web/side-panel.mjs';
import { createPageTabs } from '../../web/page-tabs.mjs';
import { PROTOCOL_VERSION } from '../../core/protocol.mjs';
import { pageOpenFixture } from '../lib/page-open.mjs';

export const name = 'panel-window';
export const title = '右パネルの別ウィンドウ: 2 つの窓のやり取り・ボタンの出し分け・持ち物の受け渡し';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** BroadcastChannel の代わり。同じ名前の口どうしで、自分以外へ届ける（本物と同じ） */
function createBus() {
  const rooms = new Map();
  return pairId => {
    const room = rooms.get(pairId) ?? new Set();
    rooms.set(pairId, room);
    const me = { receivers: new Set(), closed: false };
    room.add(me);
    return {
      post: message => { for (const other of room) if (other !== me && !other.closed) for (const fn of other.receivers) fn(structuredClone(message)); },
      listen: fn => { me.receivers.add(fn); return () => me.receivers.delete(fn); },
      close: () => { me.closed = true; room.delete(me); },
    };
  };
}

function memoryStorage() {
  const map = new Map();
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key), map };
}

export default async function (t) {
  // ---- 組の名前と URL
  {
    const id = newPairId();
    assert.ok(isPairId(id), '作った組の名前はそのまま使える');
    assert.equal(isPairId('../x'), false); assert.equal(isPairId('short'), false); assert.equal(isPairId(null), false);
    const url = new URL(panelWindowUrl('http://127.0.0.1:7420', id, 'tok en'));
    assert.equal(url.pathname, '/'); assert.equal(url.searchParams.get('panelWindow'), id); assert.equal(url.searchParams.get('token'), 'tok en');
    t.ok('組の名前は URL に載る字だけ・別ウィンドウの URL は同じ index.html', true);
  }

  // ---- 切り出す → 別ウィンドウが立ち上がる → 選択・開く・使う → 元に戻す
  {
    const connect = createBus();
    const storage = memoryStorage();
    const log = [];
    let opened = null;
    let current = { sessionId: 's1', cwd: '/w' };
    const host = createPanelWindowHost({
      storage, connect, newId: () => 'pair-0001', current: () => current,
      openWindow: id => { opened = id; },
      focusWindow: id => log.push(['focus', id]),
      onOut: () => log.push(['out']),
      onReturn: (snapshot, reason) => log.push(['return', snapshot, reason]),
      useFile: (file, id) => log.push(['useFile', file.path, id]),
      useText: (text, id) => log.push(['useText', text, id]),
      jump: (event, id) => log.push(['jump', event.seq, id]),
    });
    assert.equal(host.popout({ panel: 'browser', tabs: 1 }), 'pair-0001');
    assert.equal(opened, 'pair-0001');
    assert.equal(storage.map.get(PANEL_WINDOW_STORE), 'pair-0001', '読み直しに備えて組を覚える');
    assert.equal(host.state, 'opening');
    // 立ち上がる前の開く頼みは待たせる
    assert.equal(host.open({ kind: 'file', ref: 'a.md', sessionId: 's1' }), true);

    const got = [];
    const guest = createPanelWindowGuest({ pairId: 'pair-0001', connect,
      onSelect: message => got.push(['select', message.sessionId, message.cwd, message.snapshot ?? null]),
      onOpen: message => got.push(['open', message.kind, message.ref]),
      onFocus: () => got.push(['focus']) });
    assert.equal(host.state, 'out');
    assert.deepEqual(got[0], ['select', 's1', '/w', { panel: 'browser', tabs: 1 }], '最初の select で持ち物を渡す');
    assert.deepEqual(got[1], ['open', 'file', 'a.md'], '待たせた開く頼みは select の後に届く');
    assert.ok(log.some(entry => entry[0] === 'out'));
    t.ok('切り出し: hello を待って会話と持ち物を渡し、待たせた頼みを流す', true);

    current = { sessionId: 's2', cwd: '/v' };
    host.select();
    assert.deepEqual(got.at(-1), ['select', 's2', '/v', null], '会話が替わったら持ち物なしで知らせる');
    host.open({ kind: 'git', sessionId: 's2' });
    assert.deepEqual(got.at(-2), ['open', 'git', undefined]);
    assert.deepEqual(got.at(-1), ['focus'], '開いたら別ウィンドウを前に出す');
    assert.deepEqual(log.at(-1), ['focus', 'pair-0001']);
    guest.useFile({ path: 'b.txt' });
    guest.useText('引用');
    guest.jump({ seq: 7 }, 's9');
    assert.deepEqual(log.slice(-3), [['useFile', 'b.txt', 's2'], ['useText', '引用', 's2'], ['jump', 7, 's9']],
      '会話で使う・会話へはメインへ返り、会話の指定が無ければ今の会話');
    t.ok('切り出し中: 会話の切り替え・開く頼み・会話で使う・会話へ', true);

    guest.dock({ panel: 'git' });
    assert.equal(host.state, 'docked');
    assert.deepEqual(log.at(-1), ['return', { panel: 'git' }, 'dock']);
    assert.equal(storage.map.has(PANEL_WINDOW_STORE), false, '戻したら組を忘れる');
    assert.equal(host.open({ kind: 'file', ref: 'c.md', sessionId: 's2' }), false, '戻した後の開く頼みはメインが開く');
    t.ok('元のウィンドウに戻す: 持ち物を持ち帰り、組を忘れる', true);
  }

  // ---- OS の ✕・読み直したメインのつなぎ直し・主プロセスの知らせ
  {
    const connect = createBus();
    const storage = memoryStorage();
    const returns = [];
    const timers = [];
    const make = () => createPanelWindowHost({
      storage, connect, newId: () => 'pair-0002', current: () => ({ sessionId: 's1' }),
      openWindow: () => {}, onReturn: (snapshot, reason) => returns.push([snapshot, reason]),
      later: (run, ms) => timers.push({ run, ms }),
    });
    const first = make();
    first.popout({ panel: 'browser' });
    const selects = [];
    let mainGone = 0;
    const guest = createPanelWindowGuest({ pairId: 'pair-0002', connect, onSelect: message => selects.push(message), onOpen: () => {}, onMainGone: () => { mainGone++; } });
    assert.equal(guest.mainHere, true);
    first.leave();
    assert.equal(mainGone, 1, 'メインが離れたら別ウィンドウに知らせる');
    assert.equal(guest.mainHere, false);
    first.dispose();
    const second = make();
    assert.equal(second.rejoin(), true, '読み直したメインは覚えた組で呼びかける');
    assert.equal(second.state, 'out', '開いたままの別ウィンドウが返事をしたら、切り出したままに戻る');
    assert.equal(selects.length, 2); assert.equal(selects[1].snapshot, undefined, 'つなぎ直しでは持ち物を送り直さない');
    t.ok('メインの読み直し: main-gone を送り、hello でつなぎ直す', true);

    second.windowGone('other-pair');
    assert.equal(timers.length, 0, 'ほかの組の知らせは無視する');
    second.windowGone('pair-0002');
    assert.equal(timers.length, 1); assert.ok(timers[0].ms > 0, '窓の最後の closed を待つ');
    guest.closed({ panel: 'browser', pages: {} });
    assert.deepEqual(returns.at(-1), [{ panel: 'browser', pages: {} }, 'closed'], '窓の closed が先に届けば、その持ち物で戻す');
    timers[0].run();
    assert.equal(returns.length, 1, '遅れて来た主プロセスの知らせで二度戻さない');
    t.ok('OS の ✕: 窓の closed で持ち物を持ち帰り、主プロセスの知らせは控え', true);

    // 窓が何も送らずに消えた（開けなかった・落ちた）
    const lost = [];
    const host = createPanelWindowHost({ storage: memoryStorage(), connect: createBus(), newId: () => 'pair-0003', current: () => ({ sessionId: 's1' }),
      openWindow: () => {}, onReturn: (snapshot, reason) => lost.push([snapshot, reason]), later: run => run() });
    host.popout({ panel: 'browser' });
    host.windowGone('pair-0003');
    assert.deepEqual(lost, [[{ panel: 'browser' }, 'closed']], '立ち上がる前に消えたら、渡すはずだった持ち物で戻す');
    const refused = createPanelWindowHost({ storage: memoryStorage(), connect: createBus(), newId: () => 'pair-0004', current: () => ({}),
      openWindow: () => false, onReturn: () => { throw new Error('戻すものは無い'); } });
    assert.equal(refused.popout({}), null); assert.equal(refused.state, 'docked');
    t.ok('窓を開けなかった・何も送らずに消えた: パネルはメインへ戻る', true);
  }

  // ---- 見出しのボタン
  {
    assert.deepEqual(withWindowButton({ head: ['tree', 'more', 'wide', 'close'] }, 'popout').head, ['tree', 'more', 'popout', 'wide', 'close'], '別ウィンドウで開くは広げるの左');
    assert.deepEqual(withWindowButton({ head: ['close'] }, 'popout').head, ['popout', 'close'], '広げるが無ければ閉じるの左');
    assert.deepEqual(withWindowButton({ head: ['wide', 'close'] }, 'dock').head, ['dock'], '別ウィンドウでは広げると閉じるの代わりに元に戻す');
    assert.deepEqual(withWindowButton({ head: ['tree', 'close'] }, 'dock').head, ['tree', 'dock']);
    const config = { head: ['wide', 'close'], toolbar: ['status'] };
    assert.equal(withWindowButton(config, null), config, 'ボタンを出さない画面は並びを変えない');
    assert.deepEqual(withWindowButton({ head: ['popout', 'wide', 'close'] }, 'popout').head, ['popout', 'wide', 'close'], '二重に足さない');
    t.ok('見出し: 別ウィンドウで開くは広げるの左、別ウィンドウでは元のウィンドウに戻すが広げるの位置', true);
  }

  // ---- メインの側の出し分け
  {
    const { createMainPanelWindow } = await import('../../web/panel-window-main.mjs');
    const listeners = {};
    const savedAdd = globalThis.addEventListener;
    globalThis.addEventListener = (type, fn) => { listeners[type] = fn; };
    try {
      const media = { matches: false, addEventListener: () => {} };
      const runtime = { osActions: true, conversationOnly: false };
      let plus = false;
      const calls = [];
      const panels = { close: () => calls.push('close'), windowChanged: () => calls.push('windowChanged'), snapshot: () => ({ panel: 'browser' }),
        restore: async () => true, openBrowser: async () => calls.push('openBrowser') };
      const bridge = { opened: [], open(id) { this.opened.push(id); return Promise.resolve(true); }, focus: id => calls.push(['focus', id]), onClosed: fn => { bridge.closed = fn; } };
      const state = { current: 's1', cwd: '/w' };
      const main = createMainPanelWindow({ state, runtime, plusBrowser: () => plus, panels: () => panels,
        useFile: () => {}, useText: () => {}, jump: () => {}, desktop: { panelWindow: bridge }, storage: memoryStorage(), media: () => media });
      assert.equal(main.windowButton(), 'popout');
      media.matches = true; assert.equal(main.windowButton(), null, '狭い画面には出さない'); media.matches = false;
      runtime.conversationOnly = true; assert.equal(main.windowButton(), null, '会話だけの窓には出さない'); runtime.conversationOnly = false;
      plus = true; assert.equal(main.windowButton(), null, 'Plus のブラウザーには出さない'); plus = false;
      runtime.osActions = false; assert.equal(main.windowButton(), null, '自分の PC でない画面には出さない'); runtime.osActions = true;
      globalThis.plyRemote = {}; assert.equal(main.windowButton(), null, '遠隔のホストの窓には出さない'); delete globalThis.plyRemote;
      t.ok('ボタンは自分の PC の、幅 760px を超える通常の表示だけ', true);

      assert.equal(main.sendElsewhere({ kind: 'file', sessionId: 's1' }), false, '切り出していなければメインが開く');
      main.onWindowButton('popout');
      assert.equal(bridge.opened.length, 1, 'デスクトップは主プロセスに窓を頼む');
      assert.ok(calls.includes('close'), '切り出したらメインの右パネルは閉じる');
      assert.equal(main.out, true);
      assert.equal(main.sendElsewhere({ kind: 'file', sessionId: 's1' }), true, '今の会話の頼みは別ウィンドウへ回す');
      assert.equal(main.sendElsewhere({ kind: 'file', sessionId: 's9' }), false, 'ほかの会話の頼みは回さない');
      main.onWindowButton('popout');
      assert.equal(bridge.opened.length, 1, '切り出し中にもう一度押したら前に出すだけ');
      assert.deepEqual(calls.at(-1), ['focus', bridge.opened[0]]);
      t.ok('開く頼みは、切り出し中の今の会話の分だけ別ウィンドウへ回す', true);

      // 主プロセスが開けなかった
      const failing = createMainPanelWindow({ state, runtime, plusBrowser: () => false, panels: () => panels,
        useFile: () => {}, useText: () => {}, jump: () => {}, storage: memoryStorage(), media: () => media,
        desktop: { panelWindow: { open: () => Promise.resolve(false), focus: () => {}, onClosed: () => {} } } });
      failing.onWindowButton('popout');
      assert.equal(failing.out, true);
      await new Promise(resolve => setTimeout(resolve, 600)); // wait: 窓が消えたときの控えの待ち（CLOSED_GRACE_MS）を越える
      assert.equal(failing.out, false, '主プロセスに断られたらメインへ戻る');
      t.ok('主プロセスが窓を開けなかったら、右パネルはメインへ戻る', true);
    } finally {
      globalThis.addEventListener = savedAdd;
    }
  }

  // ---- ページのタブの持ち物
  {
    const origin = 'http://localhost:8123';
    const source = createPageTabs({ origin, pageOpen: pageOpenFixture('http://localhost:8125') });
    await source.open({ sessionId: 'one', kind: 'file', path: 'D:/work/a.html' });
    await source.open({ sessionId: 'one', kind: 'viz', vizHash: 'ab'.repeat(32), entry: 'chart.html' });
    await source.open({ sessionId: 'two', kind: 'git' });
    await source.open({ sessionId: 'two', kind: 'new' });
    const snap = source.snapshot();
    assert.deepEqual(Object.keys(snap).sort(), ['one', 'two']);
    assert.equal(snap.one.length, 2); assert.equal(snap.two.length, 1, '新しいタブは持ち物に入れない');
    assert.ok(!JSON.stringify(snap).includes('8125'), 'URL・鍵は持ち物に入れない（受け取った側が取り直す）');
    const target = createPageTabs({ origin, pageOpen: pageOpenFixture('http://localhost:8125') });
    await target.open({ sessionId: 'one', kind: 'file', path: 'D:/work/old.html' });
    const map = await target.restore(structuredClone(snap));
    assert.deepEqual(target.list('one').map(tab => tab.page.kind), ['html', 'viz'], '前のタブを閉じて、持ち物のタブに置き換える');
    assert.equal(target.list('one')[1].page.vizHash, 'ab'.repeat(32));
    assert.deepEqual(target.list('two').map(tab => tab.page.kind), ['git']);
    assert.equal(map.size, 3, '古いタブから新しいタブへの対応を返す');
    t.ok('ページのタブ: 開き方だけを渡し、受け取った側で開き直す', true);
  }

  // ---- 約束の版
  {
    const source = fs.readFileSync(path.join(ROOT, 'web', 'panel-window.mjs'), 'utf8');
    assert.equal(Number(source.match(/export const PROTOCOL = (\d+);/)?.[1]), PROTOCOL_VERSION, '画面の約束の版はサーバーと同じ');
    const client = fs.readFileSync(path.join(ROOT, 'web', 'client.mjs'), 'utf8');
    assert.ok(/import \{ PROTOCOL \} from '\.\/panel-window\.mjs';/.test(client), 'メインの画面は同じ値を使う');
    const firstImport = client.match(/^import .+$/m)?.[0] ?? '';
    assert.ok(client.indexOf("from './panel-window.mjs'") < client.indexOf("from './transport.mjs'") || !client.includes("from './transport.mjs'"),
      `別ウィンドウの入口は client.mjs の本体より先に読む（最初の import: ${firstImport}）`);
    t.ok('約束の版はサーバーと同じ 1 か所（web/panel-window.mjs）', true);
  }
}
