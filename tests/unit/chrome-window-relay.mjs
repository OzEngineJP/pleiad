import assert from 'node:assert/strict';
import { createChromeWindowRelay, guardChromeOperations } from '../../web/chrome-window-relay.mjs';

export const name = 'chrome-window-relay';
export const title = 'AI のブラウザーの窓のタブ: 主の画面が映像・入力・札を中継し、閉じたら右パネルへ戻す';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fakeBridge() {
  const sent = [], dropped = [];
  let listener = null, synced = 0;
  return {
    sent, dropped,
    get synced() { return synced; },
    request: message => listener?.(message),
    onChromeRequest(fn) { listener = fn; return () => { listener = null; }; },
    chromeSend: request => sent.push(request),
    chromeDrop: request => dropped.push(request.sessionId),
    chromeSync: () => { synced += 1; },
  };
}

function fakeOperations({ inputError = null } = {}) {
  const calls = [];
  const record = (name, result = null) => async args => { calls.push([name, args]); return result; };
  return {
    calls,
    startScreencast: record('start', { state: { sequence: 1, tabId: 'tab-ai', agentTabId: 'tab-ai' } }),
    stopScreencast: record('stop'),
    acknowledgeScreencast: record('ack'),
    inputScreencast: async args => { calls.push(['input', args]); if (inputError) throw inputError; return { info: { cursor: 'pointer' } }; },
    navigate: record('navigate'),
    pinWindow: record('pin', { state: { sequence: 2, tabId: 'tab-2', agentTabId: 'tab-ai' } }),
    takeOver: record('takeOver'),
    resume: record('resume'),
  };
}

export default async function(t) {
  assert.equal(createChromeWindowRelay({ bridge: {}, operations: fakeOperations(), describe: () => ({}) }), null, '橋が無い（ブラウザー版）なら中継しない');

  {
    const bridge = fakeBridge(), local = fakeOperations(), remote = fakeOperations();
    const sessionId = 'same', hostId = 'b'.repeat(26), ref = { hostId, sessionId };
    const opened = [];
    const relay = createChromeWindowRelay({
      bridge, held: [sessionId, ref], operationsFor: host => host ? remote : local,
      otherHostOf: () => null, describe: () => ({ title: 'local' }), openPanel: id => opened.push(id),
    });
    const far = relay.forHost(hostId);
    const frame = { sessionId, source: 'chrome', type: 'frame', data: 'remote', seq: 1 };
    assert.equal(far.onMessage({ ...frame, sessionId: 'other' }), false);
    far.onMessage(frame);
    relay.onMessage({ ...frame, data: 'local' });
    assert.deepEqual(bridge.sent.map(r => [r.hostId, r.message.data]), [[hostId, 'remote'], [undefined, 'local']]);
    for (const method of ['start', 'input', 'navigate', 'takeOver', 'resume']) bridge.request({ ...ref, method, args: { url: 'https://example.com/' } });
    await tick();
    assert.deepEqual(remote.calls.map(([name]) => name), ['start', 'input', 'navigate', 'takeOver', 'resume', 'ack']);
    assert.deepEqual(local.calls, []);
    assert.equal(bridge.sent.some(r => r.hostId && r.message.title === 'local'), false);
    far.disconnected();
    assert.deepEqual(bridge.sent.at(-1).message, { type: 'video', stale: true });
    assert.equal(bridge.sent.at(-1).hostId, hostId);
    bridge.request({ ...ref, method: 'input' });
    bridge.request({ sessionId, method: 'input' });
    await tick();
    assert.equal(remote.calls.filter(([name]) => name === 'input').length, 1);
    assert.equal(local.calls[0][0], 'input');
    bridge.request({ ...ref, method: 'stop' });
    await tick();
    const n = remote.calls.length;
    far.reconnected();
    await tick();
    assert.equal(remote.calls.length, n, '切断中に隠れたタブは再接続だけでは配信しない');
    bridge.request({ ...ref, method: 'start' });
    await tick();
    assert.equal(remote.calls.at(-1)[0], 'start');
    far.onMessage(frame);
    assert.ok(bridge.sent.some(r => r.hostId === hostId && r.message.type === 'video' && r.message.stale === false));
    far.disconnected();
    remote.startScreencast = async () => { throw new Error('closed'); };
    far.reconnected();
    await tick();
    assert.equal(bridge.sent.at(-1).message.type, 'ended');
    far.release(sessionId);
    assert.equal(remote.calls.at(-1)[0], 'stop');
    assert.deepEqual(opened, []);
    assert.ok(relay.holds(sessionId));
    relay.dispose();
    t.ok('同じ会話番号でも映像・入力・切断・再接続・戻す先はホストごと', true);
  }

  const bridge = fakeBridge(), operations = fakeOperations();
  const events = [];
  const relay = createChromeWindowRelay({
    bridge, operations,
    describe: (sessionId, state) => ({ viewOnly: state?.tabId === state?.agentTabId, badge: { visible: true, mode: state?.tabId === state?.agentTabId ? 'ai' : 'human', name: 'Claude' }, url: 'https://example.com/', title: 'Example' }),
    refused: (sessionId, tabId) => events.push(['refused', sessionId, tabId]),
    onHold: sessionId => events.push(['hold', sessionId]),
    onChange: () => events.push(['change']),
    openPanel: (sessionId, state) => events.push(['open', sessionId, state?.tabId ?? null]),
  });
  assert.equal(bridge.synced, 1, '主の画面が読み直したら、窓のタブに映し直しを頼む');

  // 持っていない会話の知らせは右パネルへ
  assert.equal(relay.onMessage({ source: 'chrome', sessionId: 's1', type: 'frame', seq: 1, data: 'AA' }), false);

  // 窓へ移す: その会話の映像は窓へ回り、右パネルへは渡さない
  relay.hold('s1');
  assert.deepEqual(events.splice(0), [['hold', 's1'], ['change']]);
  assert.equal(relay.holds('s1'), true);
  assert.equal(relay.onMessage({ source: 'chrome', sessionId: 's1', type: 'frame', seq: 3, data: 'AAA', metadata: { deviceWidth: 800 } }), true, '持っている会話の映像は窓へ回す');
  assert.equal(relay.onMessage({ source: 'files', sessionId: 's1', type: 'frame', seq: 3, data: 'AAA' }), false, 'Chrome 以外の映像は回さない');
  assert.deepEqual(bridge.sent.at(-1), { sessionId: 's1', message: { type: 'frame', data: 'AAA', seq: 3, metadata: { deviceWidth: 800 }, tabId: null } });

  // 窓のタブが映し始める: 大きさで映し、右パネルで選んでいたタブへ合わせ、聞き始める前に届いた 1 枚を渡し直す
  bridge.sent.length = 0;
  bridge.request({ sessionId: 's1', method: 'start', args: { width: 1000.4, height: 99999, scale: 2, target: 'tab-2' }, reqId: 'r1' });
  await tick(); await tick(); await tick();
  assert.deepEqual(operations.calls.find(c => c[0] === 'start')[1], { sessionId: 's1', source: 'chrome', width: 1000, height: 4320, scale: 2, device: 'pc' }, '大きさは上限に収める');
  assert.deepEqual(operations.calls.find(c => c[0] === 'pin')[1], { sessionId: 's1', windowId: null, tabId: 'tab-2' }, '選んでいたタブを映す');
  assert.ok(bridge.sent.some(s => s.message.type === 'frame' && s.message.seq === 3), '最後の 1 枚を渡し直す');
  assert.ok(operations.calls.some(c => c[0] === 'ack' && c[1].seq === 3), '渡し直した 1 枚の返事を返す（サーバーを待たせない）');
  const control = bridge.sent.find(s => s.message.type === 'control')?.message;
  assert.deepEqual(control, { type: 'control', viewOnly: false, badge: { visible: true, mode: 'human', name: 'Claude' }, url: 'https://example.com/', title: 'Example', suspended: false }, '見出し（URL・札）を窓へ');
  assert.deepEqual(bridge.sent.find(s => s.message.type === 'reply')?.message, { type: 'reply', reqId: 'r1', ok: true });

  // 届いた印・入力・行き先は、窓のタブの頼みとして主の画面の操作に直す
  operations.calls.length = 0; bridge.sent.length = 0;
  bridge.request({ sessionId: 's1', method: 'ack', args: { seq: 4, mark: true } });
  bridge.request({ sessionId: 's1', method: 'input', args: { input: { type: 'click', x: 1, y: 2 } }, reqId: 'r2' });
  bridge.request({ sessionId: 's1', method: 'navigate', args: { url: 'https://example.org/' }, reqId: 'r3' });
  await tick(); await tick();
  assert.deepEqual(operations.calls.find(c => c[0] === 'ack')[1], { sessionId: 's1', source: 'chrome', seq: 4, mark: true });
  assert.deepEqual(operations.calls.find(c => c[0] === 'input')[1], { sessionId: 's1', source: 'chrome', tabId: 'tab-2', input: { type: 'click', x: 1, y: 2 } }, '入力は主の画面まで戻り、映しているタブへ');
  assert.deepEqual(operations.calls.find(c => c[0] === 'navigate')[1], { sessionId: 's1', targetId: 'tab-2', action: 'navigate', input: 'https://example.org/' });
  // 戻る・進む・再読み込みは右パネルのアドレス欄と同じ操作。ほかの action（close・new など）は窓から頼めない
  operations.calls.length = 0;
  for (const action of ['back', 'forward', 'reload', 'close', 'new']) bridge.request({ sessionId: 's1', method: 'navigate', args: { action, url: action === 'new' ? '' : undefined } });
  await tick(); await tick();
  assert.deepEqual(operations.calls.filter(c => c[0] === 'navigate').map(c => c[1]), ['back', 'forward', 'reload'].map(action => ({ sessionId: 's1', targetId: 'tab-2', action })),
    '戻る・進む・再読み込みだけを、映しているタブへ');
  assert.deepEqual(bridge.sent.find(s => s.message.reqId === 'r2')?.message, { type: 'reply', reqId: 'r2', ok: true, result: { info: { cursor: 'pointer' } } }, '入力の結果を窓へ返す');

  // 状態・入力欄の知らせ。映していないタブの入力欄は回さない
  bridge.sent.length = 0;
  relay.onMessage({ source: 'chrome', sessionId: 's1', type: 'interaction', interaction: { tabId: 'other', fields: [] } });
  relay.onMessage({ source: 'chrome', sessionId: 's1', type: 'interaction', interaction: { tabId: 'tab-2', fields: [] } });
  relay.onMessage({ source: 'chrome', sessionId: 's1', type: 'state', state: { sequence: 1, tabId: 'tab-ai', agentTabId: 'tab-ai' } });
  assert.deepEqual(bridge.sent.map(s => s.message.type), ['interaction'], '古い状態は捨てる');
  relay.onMessage({ source: 'chrome', sessionId: 's1', type: 'state', state: { sequence: 5, tabId: 'tab-ai', agentTabId: 'tab-ai' } });
  assert.equal(bridge.sent.at(-1).message.viewOnly, true, 'AI のタブへ移ったら見るだけの札');
  assert.equal(bridge.sent.at(-1).message.badge.mode, 'ai');
  relay.onMessage({ source: 'chrome', sessionId: 's1', type: 'video', lag: true, stale: false });
  assert.equal(bridge.sent.at(-1).message.type, 'video');

  // 引き継ぐ・AI に戻す
  bridge.request({ sessionId: 's1', method: 'takeOver', reqId: 'r4' });
  bridge.request({ sessionId: 's1', method: 'resume', reqId: 'r5' });
  await tick(); await tick();
  assert.deepEqual(operations.calls.find(c => c[0] === 'takeOver')[1], { sessionId: 's1', by: 'screen', tabId: 'tab-ai' });
  assert.deepEqual(operations.calls.find(c => c[0] === 'resume')[1], { sessionId: 's1' });

  // 持っていない会話への start 以外の頼みは断る
  bridge.request({ sessionId: 's2', method: 'input', args: { input: { type: 'click' } }, reqId: 'r6' });
  await tick(); await tick();
  assert.equal(bridge.sent.find(s => s.message.reqId === 'r6')?.message.code, 'not-held');
  t.ok('窓のタブの頼みを主の画面の操作に直し、映像と札を窓へ回す', true);

  // サーバーが見るだけと断った: 札を AI の形へ戻す（エラーにしない）
  const refusedBridge = fakeBridge(), refusedEvents = [];
  const viewOnly = Object.assign(new Error('view-only'), { code: 'view-only' });
  const refusing = createChromeWindowRelay({ bridge: refusedBridge, operations: fakeOperations({ inputError: viewOnly }), describe: () => ({}), refused: (...args) => refusedEvents.push(args) });
  refusing.hold('s1');
  refusedBridge.request({ sessionId: 's1', method: 'input', args: { input: { type: 'click' } }, reqId: 'q1' });
  await tick(); await tick();
  assert.deepEqual(refusedBridge.sent.find(s => s.message.reqId === 'q1')?.message, { type: 'reply', reqId: 'q1', ok: true, blocked: true });
  assert.deepEqual(refusedEvents, [['s1', null]]);
  t.ok('見るだけと断られた入力は、窓で [引き継ぐ] を促す', true);

  // 窓を閉じた・✕・右パネルに入れる: 右パネルへ戻る（移動）。その後の映像は右パネルへ
  events.length = 0;
  assert.equal(relay.release('s1'), true);
  assert.deepEqual(events, [['change'], ['open', 's1', 'tab-ai']], '戻ってきたら右パネルで、窓が見ていたタブを開く');
  assert.equal(relay.holds('s1'), false);
  assert.equal(relay.onMessage({ source: 'chrome', sessionId: 's1', type: 'frame', seq: 9, data: 'B' }), false, '戻した後の映像は右パネルへ');
  assert.equal(relay.release('s1'), false);
  t.ok('窓から戻したら右パネルで開き直す', true);

  // 右パネルがその会話の映像を開き直す: 窓のタブを外す。窓へ移した後の右パネルの「止める」は送らない
  relay.hold('s3');
  const guarded = guardChromeOperations(operations, () => relay);
  operations.calls.length = 0;
  await guarded.stopScreencast({ sessionId: 's3', source: 'chrome' });
  assert.equal(operations.calls.some(c => c[0] === 'stop'), false, '窓が受けている映像を右パネルが止めない');
  await guarded.stopScreencast({ sessionId: 's4', source: 'chrome' });
  assert.equal(operations.calls.filter(c => c[0] === 'stop').length, 1, 'ほかの会話は止める');
  await guarded.startScreencast({ sessionId: 's3', source: 'chrome', width: 800, height: 600 });
  assert.deepEqual(bridge.dropped, ['s3'], '右パネルが映し始めたら窓のタブを外す');
  assert.equal(relay.holds('s3'), false);
  assert.equal(operations.calls.filter(c => c[0] === 'start').length, 1);
  assert.equal(typeof guarded.navigate, 'function', 'ほかの操作はそのまま');
  t.ok('右パネルが開き直したら窓のタブを外す（同じ会話の映像は 1 か所）', true);

  // つなぎ直し: 窓のタブの大きさで映し直す
  relay.hold('s5');
  bridge.request({ sessionId: 's5', method: 'start', args: { width: 640, height: 480 } });
  await tick(); await tick(); await tick();
  operations.calls.length = 0;
  relay.reconnected();
  await tick();
  assert.deepEqual(operations.calls.filter(c => c[0] === 'start').map(c => [c[1].sessionId, c[1].width, c[1].height]), [['s5', 640, 480]]);
  relay.dispose();
  assert.equal(relay.holds('s5'), false);
  t.ok('つなぎ直したら窓のタブの映像を映し直す', true);

  // 窓の Chrome が開き直された（chromeWindow: windows > 0）: 窓のタブが映している会話は、タブの大きさで映し直す（閉じた後のカーテンから戻す）
  {
    const b = fakeBridge(), ops = fakeOperations();
    const r = createChromeWindowRelay({ bridge: b, operations: ops, describe: (id, state) => ({ viewOnly: state?.tabId === state?.agentTabId, badge: { visible: true, mode: 'human' }, url: 'https://example.com/', title: 'Example' }) });
    assert.equal(typeof r.windowEvent, 'function', '窓の Chrome の開閉を受け取る口がある');
    assert.equal(r.windowEvent({ type: 'chromeWindow', sessionId: 's1', windows: 1 }), false, '持っていない会話の chromeWindow では映し直さない');
    r.hold('s1');
    assert.equal(r.windowEvent({ type: 'chromeWindow', sessionId: 's1', windows: 1 }), false, '映す大きさを知る前（start の前）は映し直さない');
    b.request({ sessionId: 's1', method: 'start', args: { width: 800, height: 600 } });
    await tick(); await tick(); await tick();
    ops.calls.length = 0; b.sent.length = 0;
    r.onMessage({ source: 'chrome', sessionId: 's1', type: 'frame', seq: 3, data: 'AAA' });
    assert.equal(r.windowEvent({ type: 'chromeWindow', sessionId: 's1', windows: 0 }), false, '窓が閉じた知らせでは映し直さない');
    assert.equal(ops.calls.filter(c => c[0] === 'start').length, 0);
    assert.equal(r.windowEvent({ type: 'chromeWindow', sessionId: 's1', windows: 2 }), true, '窓が開いたら映し直す');
    await tick(); await tick();
    assert.deepEqual(ops.calls.filter(c => c[0] === 'start').map(c => c[1]), [{ sessionId: 's1', source: 'chrome', width: 800, height: 600, scale: 1, device: 'pc' }], '窓のタブの大きさで映し直す');
    assert.ok(b.sent.some(s => s.message.type === 'control' && s.message.url === 'https://example.com/'), '見出しをまた窓へ');
    r.dispose();
    t.ok('窓の Chrome が開き直されたら、窓のタブの会話をタブの大きさで映し直す', true);
  }

  // start と hold の順番に依らず、最初の start だけタブを合わせる（openEntry の drop と入れ違っても）
  {
    const b = fakeBridge(), ops = fakeOperations();
    const r = createChromeWindowRelay({ bridge: b, operations: ops, describe: () => ({}) });
    r.hold('s1');
    b.request({ sessionId: 's1', method: 'start', args: { width: 800, height: 600, target: 'tab-2' }, reqId: 'a' });
    await tick(); await tick(); await tick();
    assert.deepEqual(ops.calls.filter(c => c[0] === 'pin').map(c => c[1]), [{ sessionId: 's1', windowId: null, tabId: 'tab-2' }], '先に hold していても、最初の start は選んでいたタブへ合わせる');
    ops.calls.length = 0;
    b.request({ sessionId: 's1', method: 'start', args: { width: 900, height: 600, target: 'tab-3' }, reqId: 'b' });
    await tick(); await tick(); await tick();
    assert.equal(ops.calls.filter(c => c[0] === 'pin').length, 0, '2 回目の start（大きさが変わった）では固定し直さない');
    assert.deepEqual(ops.calls.filter(c => c[0] === 'start').map(c => [c[1].width, c[1].height]), [[900, 600]], '大きさは新しい方で映し直す');
    // 窓のタブが先に start を送った（hold より前）ときも同じ
    const b2 = fakeBridge(), ops2 = fakeOperations();
    const r2 = createChromeWindowRelay({ bridge: b2, operations: ops2, describe: () => ({}) });
    b2.request({ sessionId: 's9', method: 'start', args: { width: 700, height: 500, target: 'tab-9' }, reqId: 'c' });
    await tick(); await tick(); await tick();
    assert.equal(r2.holds('s9'), true, 'start が来たら窓のタブの会話を持つ');
    assert.deepEqual(ops2.calls.filter(c => c[0] === 'pin').map(c => c[1]), [{ sessionId: 's9', windowId: null, tabId: 'tab-9' }]);
    r.dispose(); r2.dispose();
    t.ok('start と hold の順番に依らず、最初の start でだけタブを合わせる', true);
  }

  // 主の画面が読み直した後: 窓に残っているタブの会話を、映し直しを頼む前に先に持つ（右パネルが先に開き直しても drop が効く）
  {
    const order = [], sent = [];
    const b = { onChromeRequest() { return () => {}; }, chromeSend: r => sent.push(r), chromeDrop: () => {}, chromeSync: () => order.push('sync') };
    const r = createChromeWindowRelay({ bridge: b, operations: fakeOperations(), describe: () => ({}), onHold: id => order.push(`hold:${id}`), held: ['s7', 's8', ''] });
    assert.deepEqual(order, ['hold:s7', 'hold:s8', 'sync'], '先に持ってから、窓に映し直しを頼む');
    assert.equal(r.holds('s7'), true);
    assert.equal(r.holds('s8'), true);
    r.drop('s7');
    assert.equal(r.holds('s7'), false, '先に持っているので、右パネルが開き直した drop が効く');
    assert.deepEqual(sent, [], '窓へは何も送らない');
    r.dispose();
    t.ok('読み直しの後は、窓に残っている会話を映し直しの前に持つ', true);
  }

  // 外したタブから遅れて届いた start は受けない（main の窓にもうそのタブが無い）
  {
    let ids = ['s1'];
    const b = fakeBridge();
    b.chromeHeld = async () => ids;
    const ops = fakeOperations();
    const r = createChromeWindowRelay({ bridge: b, operations: ops, describe: () => ({}) });
    ids = [];
    b.request({ sessionId: 's1', method: 'start', args: { width: 800, height: 600 }, reqId: 'z1' });
    await tick(); await tick(); await tick();
    assert.equal(r.holds('s1'), false, '窓にタブが無い会話の start では持たない');
    assert.equal(ops.calls.filter(c => c[0] === 'start').length, 0, '右パネルの映像の行き先を窓へ移さない');
    assert.equal(b.sent.find(s => s.message.reqId === 'z1')?.message.code, 'not-held');
    ids = ['s2'];
    b.request({ sessionId: 's2', method: 'start', args: { width: 800, height: 600 }, reqId: 'z2' });
    await tick(); await tick(); await tick();
    assert.equal(r.holds('s2'), true, '窓にタブがある会話の start は受ける');
    assert.equal(ops.calls.filter(c => c[0] === 'start').length, 1);
    r.dispose();
    t.ok('外したタブから遅れて届いた start は受けない', true);
  }
}
