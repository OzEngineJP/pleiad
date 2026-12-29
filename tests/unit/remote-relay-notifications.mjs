// リモートのホストで動く委譲の子の承認の中継（remoteCards）が、手元の子の承認と同じく
// 「あなた待ち」（notifications.waits）・通知のベル（notifications.count / notificationsChanged）・
// PC の通知（permissionNotice）・bot のスレッドの印（ThreadState.state / live）に出て、
// つなぎ直し・この PC の再起動で通知を重ねず、決着（この PC で答える・ホストで答える・ホストが止まる／離れる）で消えること、
// および手元の委譲の子の祖先複製（relay: true, !remote）が通知を二重にしないことを確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { createRemoteDevice } from '../../core/remote/device.mjs';

export const name = 'remote-relay-notifications';
export const title = 'ホストの子の承認の中継: あなた待ち・ベル・PC 通知・bot スレッドの印に出る・つなぎ直しと再起動で二重にならない・決着で消える';

const SECRET = crypto.randomBytes(32).toString('base64url');
const prompt = (toolName, args) => 'ply:' + JSON.stringify({ name: toolName, arguments: args });
const within = (p, ms, label) => {
  let timer;
  return Promise.race([
    Promise.resolve(p).finally(() => clearTimeout(timer)),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} が ${ms}ms で終わらない`)), ms); }),
  ]);
};
const until = async (fn, ms, label) => {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    last = await fn();
    if (last) return last;
    if (Date.now() > end) throw new Error(`${label} が ${ms}ms で満たされない: ${JSON.stringify(last ?? null)?.slice(0, 300)}`);
    await sleep(80);
  }
};

export default async function (t) {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-remote-relay-notif-')));
  const hostDir = path.join(scratch, 'host');
  const termDir = path.join(scratch, 'term');
  const devDir = path.join(scratch, 'device');
  let relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
  const relayPort = (await relay.listen(0, '127.0.0.1')).port;
  const restartRelay = async () => {
    await within(relay.close(), 5000, '中継の停止');
    relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
    await within(relay.listen(relayPort, '127.0.0.1'), 5000, '中継の立て直し');
  };

  const gates = await createFakeGates(scratch);
  const host = await startServer({ env: { PLEIAD_BACKENDS: 'fake', ...gates.env }, dataDir: hostDir, timeoutMs: 30_000 });
  const ch = await open({ port: host.port, token: host.token });
  const hostCmd = (command, args = {}) => within(ch.cmd(command, args), 15_000, `ホストの ${command}`);
  let term = null;
  let ct = null;
  const extraClients = [];

  const startTerm = async () => {
    term = await startServer({
      env: { PLEIAD_BACKENDS: 'fake', FAKE_REMOTE_DEVICE_DIR: devDir },
      dataDir: termDir,
      entry: path.join(ROOT, 'tests', 'lib', 'remote-agent-parent-port.mjs'),
      timeoutMs: 60_000,
    });
    ct = await open({ port: term.port, token: term.token });
  };
  // サーバーが閉じたと知る前は、通知がまだこの画面へ送られる
  const disconnect = client => new Promise(resolve => { client.ws.once('close', resolve); client.close(); });
  // 画面（WS）をつながずに読む。つなぐと、その時点で待っている承認の通知が送られる
  const waitsWithoutScreen = async () => {
    const { origin, cliToken } = JSON.parse(await fs.readFile(path.join(termDir, 'control.json'), 'utf8'));
    const res = await fetch(`${origin}/api/ops/notifications.waits`, {
      method: 'POST', headers: { authorization: `Bearer ${cliToken}`, 'content-type': 'application/json' }, body: '{}' });
    return (await res.json()).result;
  };
  const stopTerm = async () => {
    for (const c of extraClients.splice(0)) c.close();
    if (ct) { ct.close(); ct = null; }
    if (term) { await term.stop().catch(() => {}); term = null; }
  };

  try {
    // ---- ペアリング
    await hostCmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: SECRET, enabled: true, hostName: 'desk-test' });
    await ch.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: 0, ms: 10_000 });
    const offer = await hostCmd('remotePairingStart');
    const dev = createRemoteDevice({ dir: devDir, app: 'test', name: 'laptop-test', platform: 'desktop' });
    const fromPair = ch.mark();
    const paired = dev.pair(offer.payload, { onCode: () => {} });
    const req = await ch.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from: fromPair, ms: 10_000 });
    await hostCmd('remotePairingApprove', { id: req.request.id });
    const { hostId, deviceId } = await within(paired, 20_000, 'ペアリング');
    await dev.closeAll();

    await startTerm();
    const termCmd = (command, args = {}) => within(ct.cmd(command, args), 15_000, `端末の ${command}`);
    const call = (op, args = {}) => termCmd('invoke', { op, args });
    const tool = async (sessionId, toolName, args, extra = {}) => {
      for (let i = 0; ; i++) {
        try {
          const from = ct.mark();
          const r = await ct.runTurn({ ...(sessionId ? { sessionId } : { backend: 'fake', cwd: ROOT }), ...extra, prompt: prompt(toolName, args) }, { ms: 60_000 });
          if (!r.events.some(e => e.type === 'tool.result')) {
            await ct.waitFor(e => e.type === 'tool.result', { from, ms: 30_000 });
            return ct.turnResult(from, { sessionId: r.sessionId });
          }
          return r;
        } catch (e) {
          if (i < 40 && /切り替え中/.test(e.message)) { await sleep(250); continue; }
          throw e;
        }
      }
    };
    const toolResult = r => {
      const e = r.events.findLast(x => x.type === 'tool.result');
      return { isError: Boolean(e?.isError), text: e?.text ?? '', json: (() => { try { return JSON.parse(e?.text); } catch { return null; } })() };
    };
    const tRows = () => termCmd('agentTasks');
    const hRows = () => hostCmd('agentTasks');

    // ホストの線が ready になるのを待つ
    const firstSession = await termCmd('newSession', { backend: 'fake', cwd: ROOT });
    const sid = firstSession.sessionId;
    await until(async () => {
      const r = await termCmd('running');
      return Object.values(r.remoteHosts ?? {}).some(h => h.name === 'desk-test' && h.online);
    }, 30_000, 'ホスト接続 ready');

    // ---- 1. ホストの子の承認 -> あなた待ち・ベル・PC 通知に出る、つなぎ直し・再起動で二重にならない、この PC で答えると消える
    const m1 = ct.mark();
    const ask1 = toolResult(await tool(sid, 'pleiad_delegate', { host: 'desk-test', kind: 'mechanical', backend: 'fake', task: 'ask', title: 'リモートで確認' }));
    t.ok('準備: ホストへの委譲が開始できる', !ask1.isError && /^pleiad-task-/.test(ask1.json?.taskId ?? ''), ask1.text);
    const card1 = await ct.waitFor(e => e.type === 'permission' && e.remote?.taskId === ask1.json.taskId, { from: m1, ms: 30_000 });
    const notice1 = await ct.waitFor(e => e.type === 'permissionNotice' && e.id === card1.id, { from: m1, ms: 10_000 }).catch(() => null);
    t.ok('中継の承認が開くと PC の通知（permissionNotice）が 1 回届く', Boolean(notice1) && notice1.sessionId === sid && notice1.notifyReply === true, JSON.stringify(notice1));
    const waits1 = await until(async () => {
      const w = await call('notifications.waits', {});
      return w.items.some(i => i.wait?.source?.card === card1.id) ? w : null;
    }, 10_000, 'あなた待ちに中継の承認が出る').catch(() => null);
    t.ok('中継の承認が「あなた待ち」（notifications.waits）に出る', Boolean(waits1) && waits1.waiting === 1 && waits1.items[0].target.sessionId === sid && waits1.items[0].ask === 'approval', JSON.stringify(waits1));
    const count1 = await call('notifications.count', {});
    const sent = await hostCmd('invoke', { op: 'notifications.waits', args: {} });
    const sharedId = waits1?.items[0]?.wait?.sharedId;
    t.ok('同じ承認は委譲先と依頼元の待ちと件数で照合できる',
      Boolean(sharedId) && count1.shared?.[0]?.sharedId === sharedId && sent.items.some(row => row.wait?.sharedId === sharedId));
    t.ok('通知のベルの件数（notifications.count.waiting）が 1 になる', count1.waiting === 1 && count1.unread >= 1, JSON.stringify(count1));
    const changed1 = ct.since(m1).some(e => e.type === 'notificationsChanged' && e.waiting >= 1);
    t.ok('notificationsChanged が配信される', changed1);

    // 別の WS が後から繋いでも permissionNotice は二重に出ない
    const ctExtra = await open({ port: term.port, token: term.token });
    extraClients.push(ctExtra);
    await sleep(300);
    t.ok('後から繋いだ画面へ PC の通知（permissionNotice）を重ねない', !ctExtra.events.some(e => e.type === 'permissionNotice' && e.id === card1.id));

    // ホストとつなぎ直して relays が送り直されても、通知・あなた待ちは増えない
    const mReconn = ct.mark();
    await restartRelay();
    await ct.waitFor(e => e.type === 'permissionRelayState' && e.id === card1.id && e.online === true, { from: mReconn, ms: 25_000 });
    await sleep(400);
    const waitsAfterReconn = await call('notifications.waits', {});
    const listAfterReconn = await call('notifications.list', { filter: 'wait' });
    t.ok('ホストとつなぎ直して送り直されても、あなた待ち・ベル・PC 通知は二重にならない',
      waitsAfterReconn.waiting === 1 && listAfterReconn.items.filter(x => x.wait?.source?.card === card1.id).length === 1
      && !ct.since(mReconn).some(e => e.type === 'permissionNotice' && e.id === card1.id),
      JSON.stringify({ waits: waitsAfterReconn.waiting, rows: listAfterReconn.items.length, notices: ct.since(mReconn).filter(e => e.type === 'permissionNotice') }));

    // この PC の Pleiad が再起動してカードを作り直しても、同じ id であなた待ちに戻り、通知を重ねない
    await stopTerm();
    await startTerm();
    const card1AfterRestart = await until(() => ct.waitingCards.find(c => c.remote?.taskId === ask1.json.taskId), 30_000, '再起動後の中継カードの復元');
    await sleep(500);
    const waitsAfterRestart = await until(async () => {
      const w = await call('notifications.waits', {});
      return w.items.some(i => i.wait?.source?.card === card1AfterRestart.id) ? w : null;
    }, 10_000, '再起動後もあなた待ちに出る').catch(() => null);
    const listAfterRestart = await call('notifications.list', { filter: 'wait' });
    t.ok('この PC の再起動でカードを作り直しても同じ id で、あなた待ちは 1 件のまま・PC 通知を重ねない',
      card1AfterRestart.id === card1.id
      && Boolean(waitsAfterRestart) && waitsAfterRestart.waiting === 1
      && listAfterRestart.items.filter(x => x.wait?.source?.card === card1.id).length === 1
      && !ct.events.some(e => e.type === 'permissionNotice' && e.id === card1.id),
      JSON.stringify({ oldId: card1.id, newId: card1AfterRestart.id, waits: waitsAfterRestart?.waiting, rows: listAfterRestart.items.length, notices: ct.events.filter(e => e.type === 'permissionNotice') }));

    // この PC で答えて決着 -> あなた待ち・ベルから消える
    const mSettle1 = ct.mark();
    await termCmd('resolvePermission', { id: card1AfterRestart.id, allow: true });
    await ct.waitFor(e => e.type === 'permissionRelayEnd' && e.id === card1AfterRestart.id, { from: mSettle1, ms: 15_000 });
    const cleared1 = await until(async () => (await call('notifications.waits', {})).waiting === 0, 10_000, 'この PC での回答後にあなた待ちが消える').catch(() => false);
    const countAfter1 = await call('notifications.count', {});
    const rowAfter1 = (await call('notifications.list', { filter: 'wait' })).items.find(x => x.wait?.source?.card === card1.id);
    t.ok('この PC で答えると、あなた待ちとベルから消え、履歴は allowed になる',
      cleared1 && countAfter1.waiting === 0 && rowAfter1?.outcome === 'allowed' && rowAfter1?.unread === false,
      JSON.stringify({ cleared1, countAfter1, rowAfter1 }));
    await until(async () => (await tRows()).find(r => r.taskId === ask1.json.taskId && r.status === 'completed'), 30_000, 'タスク 1 完了');

    // ---- 2. ホスト側で答えた決着 -> あなた待ち・ベルから消える
    const m2 = ct.mark();
    const ask2 = toolResult(await tool(sid, 'pleiad_delegate', { host: 'desk-test', kind: 'mechanical', backend: 'fake', task: 'ask' }));
    const card2 = await ct.waitFor(e => e.type === 'permission' && e.remote?.taskId === ask2.json.taskId, { from: m2, ms: 30_000 });
    await until(async () => (await call('notifications.waits', {})).items.some(i => i.wait?.source?.card === card2.id), 10_000, '2 件目があなた待ちに出る');
    const hostChild2 = (await hRows()).find(r => r.taskId === ask2.json.taskId).sessionId;
    const hostCard2 = await until(() => ch.waitingCards.find(p => p.sessionId === hostChild2 && !p.relay), 15_000, 'ホスト側のカード 2');
    const mSettle2 = ct.mark();
    await hostCmd('resolvePermission', { id: hostCard2.id, allow: false });
    await ct.waitFor(e => e.type === 'permissionRelayEnd' && e.id === card2.id, { from: mSettle2, ms: 15_000 });
    const cleared2 = await until(async () => (await call('notifications.waits', {})).waiting === 0, 10_000, 'ホスト側回答後に消える').catch(() => false);
    const rowAfter2 = (await call('notifications.list', { filter: 'wait' })).items.find(x => x.wait?.source?.card === card2.id);
    t.ok('ホスト側で拒否すると、あなた待ちとベルから消え、履歴は denied になる',
      cleared2 && (await call('notifications.count', {})).waiting === 0 && rowAfter2?.outcome === 'denied',
      JSON.stringify({ cleared2, rowAfter2 }));
    await until(async () => (await tRows()).find(r => r.taskId === ask2.json.taskId && r.status === 'completed'), 30_000, 'タスク 2 完了');

    // ---- 3. bot のスレッドからホストへ委譲 -> あなた待ち・スレッドの印（waiting）になり、ホスト停止／決着で消える
    await call('settings.set', { key: 'botEnabled', value: true });
    const owl = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const devChan = await call('channels.create', { name: 'dev', members: [owl.id] });
    // 画面から作る新しいスレッドは既定で「子にも許可」が空なので、まずスレッドを立てて desk-test を許可してから委譲させる
    const rootPost = await call('channels.post', { channelId: devChan.id, text: '@Owl echo:準備完了' });
    await until(async () => {
      const r = await call('channels.read', { channelId: devChan.id, threadId: rootPost.id });
      return r.posts.some(p => p.author?.kind === 'bot' && p.state === 'done');
    }, 20_000, 'bot の準備返答');
    await call('channels.setThreadPlace', { channelId: devChan.id, threadId: rootPost.id, botId: owl.id, childHosts: [hostId] });
    const mBot = ct.mark();
    const botPrompt = '@Owl ' + prompt('pleiad_delegate', { host: 'desk-test', kind: 'mechanical', backend: 'fake', task: 'ask', title: 'bot からホスト' });
    await call('channels.post', { channelId: devChan.id, threadId: rootPost.id, text: botPrompt });
    const botCard = await ct.waitFor(e => e.type === 'permission' && e.remote?.hostName === 'desk-test' && e.id !== card1.id && e.id !== card2.id, { from: mBot, ms: 30_000 });
    const botNotice = await ct.waitFor(e => e.type === 'permissionNotice' && e.id === botCard.id, { from: mBot, ms: 10_000 }).catch(() => null);
    const botWaits = await until(async () => {
      const w = await call('notifications.waits', {});
      return w.items.find(i => i.wait?.source?.card === botCard.id) ?? null;
    }, 10_000, 'bot の中継承認があなた待ちに出る').catch(() => null);
    const botThreadWaiting = await until(async () => {
      const r = await call('channels.read', { channelId: devChan.id, threadId: rootPost.id });
      const th = r.threads?.[0];
      return th?.state === 'waiting' && th.live?.[owl.id] === 'waiting' ? th : null;
    }, 10_000, 'bot のスレッドが waiting になる').catch(() => null);
    t.ok('bot のスレッドからホストへ委譲した承認が、スレッド宛てのあなた待ちと PC 通知に出る',
      Boolean(botWaits) && botWaits.target.channelId === devChan.id && botWaits.target.threadId === rootPost.id && botWaits.actor?.name === 'Owl' && Boolean(botNotice),
      JSON.stringify({ botWaits, botNotice }));
    t.ok('bot のスレッドの印（ThreadState.state と live）が waiting になる（ターン終了後も維持）',
      Boolean(botThreadWaiting),
      JSON.stringify((await call('channels.read', { channelId: devChan.id, threadId: rootPost.id })).threads?.[0]));

    // ホスト側で子を止める（abort）-> あなた待ち・ベル・スレッドの印から消える
    const botHostChild = (await hRows()).find(r => r.taskId === botCard.remote.taskId)?.sessionId;
    const mStop = ct.mark();
    await hostCmd('abort', { sessionId: botHostChild });
    await ct.waitFor(e => e.type === 'permissionRelayEnd' && e.id === botCard.id, { from: mStop, ms: 20_000 });
    const botCleared = await until(async () => (await call('notifications.waits', {})).waiting === 0, 10_000, 'ホスト中断後にあなた待ちが消える').catch(() => false);
    const botThreadCleared = await until(async () => {
      const r = await call('channels.read', { channelId: devChan.id, threadId: rootPost.id });
      const th = r.threads?.[0];
      return th && th.state !== 'waiting' && !th.live?.[owl.id] ? th : null;
    }, 10_000, 'ホスト中断後にスレッドの印が消える').catch(() => null);
    const botRowAfter = (await call('notifications.list', { filter: 'wait' })).items.find(x => x.wait?.source?.card === botCard.id);
    t.ok('ホスト側で子が止まると、あなた待ち・ベル・スレッドの印から消え、履歴は cancelled になる',
      botCleared && (await call('notifications.count', {})).waiting === 0 && Boolean(botThreadCleared) && botRowAfter?.outcome === 'cancelled',
      JSON.stringify({ botCleared, botThreadCleared, botRowAfter }));

    // ---- 4. 画面が誰も繋がっていない間に中継の承認が届き、後から画面が繋いだとき notifyWaiting で 1 回だけ通知される
    const delayed = toolResult(await tool(sid, 'pleiad_delegate', { host: 'desk-test', kind: 'mechanical', backend: 'fake', task: 'steps:' + JSON.stringify({ steps: [{ gate: 'late-ask' }, { ask: true, tool: 'fake_write' }] }) }));
    t.ok('準備: 遅延承認の委譲が開始できる', !delayed.isError && Boolean(delayed.json?.taskId), delayed.text);
    // 画面を全部切断してから承認を出させ、この PC に届くのを待つ
    for (const c of extraClients.splice(0)) await disconnect(c);
    await disconnect(ct);
    ct = null;
    await gates.open('late-ask');
    await until(async () => (await waitsWithoutScreen())?.waiting === 1, 20_000, '切断中の承認があなた待ちに出る');
    // 画面を再接続 -> notifyWaiting で 1 回だけ permissionNotice が届く
    ct = await open({ port: term.port, token: term.token });
    const delayedCard = await until(() => ct.waitingCards.find(c => c.remote?.taskId === delayed.json.taskId), 20_000, '切断中に届いた中継カード');
    const delayedNotice = await ct.waitFor(e => e.type === 'permissionNotice' && e.id === delayedCard.id, { from: 0, ms: 5_000 }).catch(() => null);
    t.ok('画面が切断中に届いた中継の承認も、再接続時の notifyWaiting で 1 回だけ通知される', Boolean(delayedNotice), JSON.stringify(ct.events.filter(e => e.type === 'permissionNotice')));
    await termCmd('resolvePermission', { id: delayedCard.id, allow: true });
    await until(async () => (await call('notifications.waits', {})).waiting === 0, 10_000, '遅延承認の決着');

    // ---- 5. 手元の委譲の子の承認（祖先複製 relay: true, !remote）は通知を二重にしない
    const mLocal = ct.mark();
    const localAsk = toolResult(await tool(sid, 'pleiad_delegate', { kind: 'mechanical', backend: 'fake', task: 'ask', title: '手元の子' }));
    const localChildId = (await tRows()).find(r => r.taskId === localAsk.json?.taskId)?.sessionId;
    const localOrig = await ct.waitFor(e => e.type === 'permission' && !e.relay && e.sessionId === localChildId, { from: mLocal, ms: 20_000 });
    const localRelay = await ct.waitFor(e => e.type === 'permission' && e.relay && !e.remote && e.sessionId === sid, { from: mLocal, ms: 20_000 });
    await sleep(300);
    const localNotices = ct.since(mLocal).filter(e => e.type === 'permissionNotice' && (e.id === localOrig.id || e.id === localRelay.id));
    t.ok('手元の委譲の子の承認は元のカードだけ通知し、祖先複製（relay && !remote）で二重に通知しない',
      localNotices.length === 1 && localNotices[0].id === localOrig.id,
      JSON.stringify(localNotices));
    const ctExtra2 = await open({ port: term.port, token: term.token });
    extraClients.push(ctExtra2);
    await sleep(300);
    t.ok('手元の委譲の子の承認で後から繋いだ画面にも祖先複製で通知しない',
      !ctExtra2.events.some(e => e.type === 'permissionNotice' && e.id === localRelay.id));
    await termCmd('resolvePermission', { id: localOrig.id, allow: true });
    await until(async () => (await tRows()).find(r => r.taskId === localAsk.json?.taskId && r.status === 'completed'), 20_000, '手元の子完了');

    // ---- 6. ホスト側が端末を取り消して離れた（revoked）-> あなた待ち・ベルから消える
    const mRevoke = ct.mark();
    const askRevoke = toolResult(await tool(sid, 'pleiad_delegate', { host: 'desk-test', kind: 'mechanical', backend: 'fake', task: 'ask' }));
    const cardRevoke = await ct.waitFor(e => e.type === 'permission' && e.remote?.taskId === askRevoke.json.taskId, { from: mRevoke, ms: 30_000 });
    await until(async () => (await call('notifications.waits', {})).items.some(i => i.wait?.source?.card === cardRevoke.id), 10_000, '取り消し前のあなた待ち');
    const mRevEnd = ct.mark();
    await hostCmd('remoteRevoke', { id: deviceId });
    await ct.waitFor(e => e.type === 'permissionRelayEnd' && e.id === cardRevoke.id, { from: mRevEnd, ms: 20_000 });
    const revokeCleared = await until(async () => (await call('notifications.waits', {})).waiting === 0, 10_000, 'ホスト離脱後にあなた待ちが消える').catch(() => false);
    const revokeRow = (await call('notifications.list', { filter: 'wait' })).items.find(x => x.wait?.source?.card === cardRevoke.id);
    t.ok('ホストが端末の許可を取り消して離れると、あなた待ち・ベルから消え、履歴は cancelled になる',
      revokeCleared && (await call('notifications.count', {})).waiting === 0 && revokeRow?.outcome === 'cancelled',
      JSON.stringify({ revokeCleared, revokeRow }));
  } finally {
    await stopTerm();
    ch.close();
    await host.stop().catch(() => {});
    await relay.close().catch(() => {});
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
