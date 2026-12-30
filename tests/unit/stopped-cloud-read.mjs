// 止まっているクラウドのホストを、起こさずに Plus の stopped-read から読む契約の試験。
//   - createStoppedCloudAccess: 一覧（lists）・チャットの履歴（chat）・チャンネルの履歴（channel）の写し方、
//     restoring / restore_failed は retryAfter 後に読み直す、読めない理由（reason）は空の会話、running は読み取りにしない
//   - createHostConnections: 止まったクラウドの口は、読み取りだけ stopped-read が答え、ほかの口は今までどおり止める
//   - createHostRouter: 止まったクラウドへの listSessions・loadSession・invoke(channels.*) は起こさず、送る（sendMessage）だけ起こす
//   - resolveConversation 用の口の状態: 止まったクラウドの会話も開ける（「止まっています」の案内へ行かない）
import { isDeepStrictEqual } from 'node:util';
import { mock } from 'node:test';
import { canReadStoppedCommand, chatBodyNotice, createStoppedCloudAccess, stoppedCloudPath } from '../../web/stopped-cloud-read.mjs';
import { createHostConnections } from '../../web/host-connection.mjs';
import { createHostRouter, settleForSend } from '../../web/host-router.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';

export const name = 'stopped-cloud-read';
export const title = '止まったクラウドの一覧・履歴を起こさず読む（stopped-read の写し・restoring の読み直し・口とルーターの切り替え）';

function scripted(replies) {
  const calls = [];
  const queue = [...replies];
  return {
    calls,
    async read(hostId, kind, params) {
      calls.push({ hostId, kind, params });
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return typeof next === 'function' ? next({ hostId, kind, params }) : next;
    },
  };
}

export default async function (t) {
  {
    let signal;
    const access = createStoppedCloudAccess({ read: (host, kind, params, abort) => {
      signal = abort;
      return new Promise(() => {});
    } });
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const pending = access.command('hostzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's' }, { timeoutMs: 30_000 });
      mock.timers.tick(229_999);
      t.ok('復元の待ち時間を含めて上限の直前まで待つ', signal && !signal.aborted);
      mock.timers.tick(1);
      const error = await pending.catch(e => e);
      t.ok('停止中の履歴の通信が返らなくても230秒で打ち切る', signal.aborted && error.noReply === true);
    } finally { mock.timers.reset(); }
  }
  // ---- 窓口のパス
  {
    t.ok('自分のホストの窓口', stoppedCloudPath({ tenantId: 'T', kind: 'lists', params: { limit: 50 } }) === '/cloud-host/T/stopped/lists?limit=50');
    t.ok('共有されたホストの窓口', stoppedCloudPath({ tenantId: 'T', hostId: 'H 1', kind: 'chat', params: { sessionId: 's1', before: 0 } }) === '/cloud-host/T/shared/H%201/stopped/chat?sessionId=s1&before=0');
  }

  // ---- 止まったクラウドのエージェント一覧: 起こさず、Pleiad エージェント 1 件を、生きているクラウドの agents.list と同じ形で返す
  {
    const src = scripted([{ state: 'ready' }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const list = await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'agents.list', {});
    t.ok('agents.list は Pleiad エージェント 1 件だけを返す', Array.isArray(list) && list.length === 1 && list[0].id === 'pleiad-agent', JSON.stringify(list.map(a => a.id)));
    t.ok('生きているクラウドの一覧と同じ項目（label・能力・既定の接続の名前）を持つ',
      typeof list[0].label === 'string' && list[0].label !== '' && list[0].capabilities && typeof list[0].capabilities === 'object' && list[0].managedConnection === true);
    t.ok('一覧の読みで stopped-read を呼ばない（ホストに触れない）', src.calls.length === 0);
    list[0].label = 'changed';
    const again = await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'agents.list', {});
    t.ok('返した一覧を書き換えても次の答えに残らない', again[0].label !== 'changed');
    const legacy = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'backends', {});
    t.ok('従来の命令名 backends も同じ一覧を返す', legacy.length === 1 && legacy[0].id === 'pleiad-agent');
    t.ok('canReadStoppedCommand は backends を通し、書き込みや別の命令は通さない',
      canReadStoppedCommand('backends', {}) === true && canReadStoppedCommand('invoke', { op: 'agents.list' }) === true
      // モデルなどは、起きている時に覚えた値を設定のまとめ読みから返す（tests/unit/stopped-read-settings.mjs）。書き込みは通さない
      && canReadStoppedCommand('invoke', { op: 'agents.models' }) === true && canReadStoppedCommand('prefs', {}) === true
      && canReadStoppedCommand('invoke', { op: 'settings.set' }) === false && canReadStoppedCommand('setModel', {}) === false);
  }

  // ---- 一覧: lists を 1 回だけ読み、会話の行とチャンネルを返す
  {
    const src = scripted([{ state: 'ready', sessions: [{ id: 's1' }], moreSessions: 0, channels: [{ id: 'c1' }], moreChannels: 0 }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const sessions = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'listSessions', {});
    const channels = await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'channels.list', {});
    t.ok('listSessions は stopped-read の sessions を返す', sessions.length === 1 && sessions[0].id === 's1' && src.calls[0].kind === 'lists');
    t.ok('channels.list は stopped-read の channels を返す', channels.channels[0].id === 'c1');
  }

  {
    const rows = [{ id: 'home', home: true }, { id: 'a' }, { id: 'b' }];
    const src = scripted([{ state: 'ready', sessions: [], channels: rows }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const list = args => access.request('h', 'channels.list', args);
    const first = await list({ limit: 2 });
    const last = await list({ limit: 2, after: first.next });
    t.ok('一括の応答を上限と続きの位置で切る', first.channels.length === 2 && first.next === 'a'
      && last.channels.length === 1 && last.channels[0].id === 'b' && last.next === null);
    const summary = await list({ sidebar: true, summaryOnly: true });
    t.ok('脇を閉じている間は一時チャットだけ', summary.channels.length === 1 && summary.channels[0].home && summary.next === '');
    t.ok('所属判定と ID 指定は対象の行だけを見る', (await list({ channelId: 'b', summaryOnly: true })).included
      && !(await list({ channelId: 'x', summaryOnly: true })).included && (await list({ channelId: 'b' })).channels[0].id === 'b');
    t.ok('見つからない位置なら空', !(await list({ after: 'gone' })).channels.length);
  }
  {
    const src = scripted([({ params }) => ({ state: 'ready', sessions: [], channels: [{ id: params.offset ? 'b' : 'a' }],
      moreChannels: params.offset ? 0 : 1 })]);
    const access = createStoppedCloudAccess({ read: src.read });
    const page = await access.request('h', 'channels.list', { after: 'a', limit: 1 });
    t.ok('一括の 200 件の境界を越えて続きを読める', page.channels[0].id === 'b' && page.next === null);
    t.ok('後続ページも ID で開ける', (await access.request('h', 'channels.get', { channelId: 'b' })).id === 'b');
  }
  {
    const src = scripted([({ params }) => ({ state: 'ready', sessions: [], channels: [],
      bots: [{ id: 'b' }], moreChannels: params.part === 'bots' ? 0 : 1 })]);
    await createStoppedCloudAccess({ read: src.read }).request('h', 'bots.list');
    t.ok('チャンネルが一括に入りきらないときは、bot の DM を結ぶ読みを足す',
      src.calls.map(c => c.params.part ?? '').join() === ',bots', JSON.stringify(src.calls));
  }

  // ---- 読む回数: 画面の読み手が何度・いくつ同時に読んでも、ホストの状態が変わるまで 1 回
  {
    const host = 'hzzzzzzzzzzzzzzzzzzzzzzzzz';
    let scope = 'personal';
    const src = scripted([{ state: 'ready', sessions: [{ id: 's1', backend: 'claude', title: 'chat', createdAt: 1, lastModified: 2 }],
      moreSessions: 0, channels: [{ id: 'c1' }], moreChannels: 0, bots: [{ id: 'b1', name: 'bot' }] }]);
    const access = createStoppedCloudAccess({ read: src.read, scope: () => scope });
    const all = () => Promise.all([
      access.command(host, 'listSessions', {}),
      access.request(host, 'channels.list', { sidebar: true, summaryOnly: true }),
      access.request(host, 'channels.list', { sidebar: true, limit: 20 }),
      access.request(host, 'channels.get', { channelId: 'c1' }),
      access.request(host, 'bots.list', {}),
      access.command(host, 'invoke', { op: 'rows.list', args: {} }),
    ]);
    const [sessions, , channels, , bots, rows] = await all();
    t.ok('会話・チャンネル・bot・行の同時の読みは stopped/lists 1 本にまとめる',
      sessions.length === 1 && channels.channels.length === 1 && bots.bots.length === 1 && rows.rows.length === 1 && src.calls.length === 1,
      JSON.stringify(src.calls));
    sessions.length = 0;
    const again = await all();
    t.ok('止まっている間は読み直さない（受け取った側の書き換えも残らない）', src.calls.length === 1 && again[0].length === 1, String(src.calls.length));
    scope = 'org';
    await all();
    t.ok('ワークスペースが違う一覧は混ぜない', src.calls.length === 2, String(src.calls.length));
    access.forget(host);
    await all();
    t.ok('ホストの状態が変わった後は読み直す', src.calls.length === 3, String(src.calls.length));
  }
  {
    const states = new Set();
    const src = scripted([{ state: 'ready', sessions: [], channels: [] }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const id = 'cloudzzzzzzzzzzzzzzzzzzzzz';
    let raw = 'cloud-stopped';
    const connections = createHostConnections({
      local: { connected: true, request: async () => null }, stoppedRead: access, isCloudHost: () => true,
      desktop: { create: () => ({ state: raw, onState: fn => { states.add(fn); return () => states.delete(fn); } }) },
    });
    const move = next => { raw = next; for (const fn of states) fn({ state: next }); };
    const list = () => connections.hostConnection(id).command('listSessions', {});
    await list();
    move('cloud-stopped');
    await list();
    t.ok('止まったままの知らせでは読み直さない', src.calls.length === 1, String(src.calls.length));
    move('connecting');
    move('cloud-stopped');
    await list();
    await list();
    t.ok('止まり直したら 1 回だけ読み直す', src.calls.length === 2, String(src.calls.length));
  }
  {
    let state = 'running';
    const woke = [];
    const access = createStoppedCloudAccess({ read: async () => ({ state, sessions: [], channels: [] }), onRunning: id => woke.push(id) });
    const list = () => access.command('h', 'listSessions', {}).catch(error => error.code);
    t.ok('起きていると答えられたら、停止中の一覧にはしない', await list() === 'host-not-stopped');
    await list();
    t.ok('起きているホストは、読み続けずにつなぎ直しを 1 回だけ頼む', woke.join() === 'h', woke.join());
    state = 'ready';
    await list();
    access.forget('h');
    state = 'running';
    await list();
    t.ok('止まってまた起きたら、もう一度頼む', woke.join() === 'h,h', woke.join());
  }

  // ---- restoring: 止まっている表示にせず、retryAfter 後に読み直す
  {
    // 止まっている間の人: channels.people は生きているときと同じ形で返り、外す操作は出さない（canRemove: false）
    const src = scripted([{ state: 'ready', enabled: true, people: [{ uid: 'u1', name: 'A' }], candidates: [{ uid: 'u2', name: 'B' }], viewerUid: 'u1', canRemove: true }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const got = await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'channels.people', { channelId: 'c1' });
    t.ok('止まっている間の人を読む', got.enabled === true && got.people[0]?.uid === 'u1' && got.candidates[0]?.uid === 'u2' && got.viewerUid === 'u1');
    t.ok('止まっている間は外す操作を出さない', got.canRemove === false);
    t.ok('持ち主は people の先頭（ownerUid は返らないので写す）', got.ownerUid === 'u1');
    t.ok('人の読みはチャンネルを指して people の種類で読む', src.calls[0].kind === 'people' && src.calls[0].params?.channelId === 'c1');
    const people = await import('../../web/channels/channel-people.mjs');
    const host = { invokeOn: (hostId, op, args) => access.request(hostId, op, args) };
    const channel = { id: 'c1', hostId: 'hzzzzzzzzzzzzzzzzzzzzzzzzz', kind: 'channel', workspaceId: 'w' };
    t.ok('loadChannelPeople が止まっている間の人を受け取る', (await people.loadChannelPeople(host, channel)).candidates.length === 1);
    // Plus が people を持たない（404 など）とき: 今までどおり人なしに落とす
    const old = createStoppedCloudAccess({ read: async () => { throw Object.assign(new Error('not found'), { status: 404 }); } });
    const off = await people.loadChannelPeople({ invokeOn: (h, op, a) => old.request(h, op, a) }, channel);
    t.ok('Plus が people を持たないなら人なしに落とす', off.enabled === false && off.candidates.length === 0 && off.canRemove === false);
  }
  {
    const waits = [];
    const src = scripted([
      { state: 'restoring', retryAfter: 3 },
      { state: 'restoring', retryAfter: 7 },
      { state: 'ready', sessions: [{ id: 'after' }], channels: [] },
    ]);
    const access = createStoppedCloudAccess({ read: src.read, wait: async (ms) => { waits.push(ms); } });
    const rows = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'listSessions', {});
    t.ok('restoring の間は読み直して、戻ったら一覧を返す', rows[0]?.id === 'after' && src.calls.length === 3);
    t.ok('retryAfter 秒後に読み直す', waits.join() === '3000,7000');
  }
  {
    const src = scripted([{ state: 'ready', sessions: [], channels: [], bots: [{ id: 'b' }] }, { state: 'ready', sessions: [], channels: [] }, { state: 'ready', reason: 'encrypted' }]);
    const access = createStoppedCloudAccess({ read: src.read });
    t.ok('停止中の bot を返す', (await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'bots.list')).bots[0]?.id === 'b');
    access.forget('hzzzzzzzzzzzzzzzzzzzzzzzzz');
    t.ok('旧版の bot 未対応を区別する', await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'bots.list').catch(e => e.code) === 'bots-unavailable');
    access.forget('hzzzzzzzzzzzzzzzzzzzzzzzzz');
    t.ok('読めない一覧は失敗', await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'channels.list').catch(e => e.code) === 'stopped-read');
  }
  {
    const waits = [];
    const src = scripted([{ state: 'restore_failed', retryAfter: 5 }]);
    const access = createStoppedCloudAccess({ read: src.read, wait: async (ms) => { waits.push(ms); } });
    const failure = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'listSessions', {}).then(() => null, error => error);
    const chat = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    t.ok('restore_failed は一覧を失敗として返す', failure?.code === 'stopped-read');
    t.ok('restore_failed の会話は空の会話（エラーにしない）', chat.messages.length === 0 && chat.total === 0);
    t.ok('restore_failed は待たず・読み直さない（読み 1 回ずつ）', waits.length === 0 && src.calls.length === 2);
  }
  // ---- restoring が続いても、読み直しは上限で止まる（見なくなった画面のために読み続けない）
  {
    const waits = [];
    const src = scripted([{ state: 'restoring', retryAfter: 999 }]);
    const access = createStoppedCloudAccess({ read: src.read, wait: async (ms) => { waits.push(ms); } });
    const failure = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'listSessions', {}).then(() => null, error => error);
    t.ok('restoring のままでも、上限で読み直しをやめて一覧の失敗を返す', failure?.code === 'stopped-read' && src.calls.length > 1 && src.calls.length <= 50, `calls=${src.calls.length}`);
    t.ok('retryAfter が大きくても 1 回の待ちは 10 秒まで', waits.length > 0 && waits.every((ms) => ms <= 10_000));
  }
  // ---- 画面が見なくなったら（signal が中止されたら）、restoring の読み直しをやめる
  {
    const control = new AbortController();
    const src = scripted([() => { control.abort(); return { state: 'restoring', retryAfter: 1 }; }]);
    const access = createStoppedCloudAccess({ read: src.read, wait: async () => {} });
    const e = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'listSessions', {}, { signal: control.signal }).then(() => null, (error) => error);
    t.ok('中止された後は読み直さない', e?.name === 'AbortError' && src.calls.length === 1, String(e?.name));
  }

  // ---- 読めない理由は空の会話（エラーの文言は出さない）
  for (const reason of ['not_found', 'unsupported_backend', 'encrypted', 'too_large']) {
    const src = scripted([{ state: 'ready', reason }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const chat = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    const posts = await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'channels.read', { channelId: 'c1' });
    t.ok(`${reason}: 空の会話・空のチャンネルで返す`, chat.messages.length === 0 && chat.total === 0 && posts.posts.length === 0);
    // 空の会話でも、理由つきなら「本文を読み込めません」と理由を運ぶ（チャンネルは今までどおり案内なしの空）
    t.ok(`${reason}: チャットは本文を読み込めない案内を運び、理由の文言を持つ`,
      chat.bodyNotice === chatBodyNotice(reason) && chat.bodyNotice.includes('本文を読み込めません') && !chat.bodyNotice.includes('bodyReason'), String(chat.bodyNotice));
    t.ok(`${reason}: チャンネルの空は案内なしのまま`, !('bodyNotice' in posts));
  }
  // ---- 理由の文言は、知っている reason ごとに分かれ、知らない reason は同じ案内を総称の理由で出す
  {
    const known = ['not_found', 'unsupported_backend', 'encrypted', 'too_large', 'restore_failed', 'restoring', 'no_snapshot'];
    const wordings = new Set(known.map(chatBodyNotice));
    t.ok('知っている reason は、それぞれ別の理由の文言', wordings.size === known.length);
    const src = scripted([{ state: 'ready', reason: 'something_new', messages: [], total: 0 }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const chat = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    t.ok('知らない reason も、本文を読み込めない案内にする（総称の理由）',
      chat.messages.length === 0 && chat.bodyNotice === chatBodyNotice('something_new') && !wordings.has(chat.bodyNotice) && chat.bodyNotice.includes('本文を読み込めません'), String(chat.bodyNotice));
    t.ok('知らない reason の生の名前は利用者に出さない', !chat.bodyNotice.includes('something_new'));
    const noSnapshot = await createStoppedCloudAccess({ read: scripted([{ state: 'ready', reason: 'no_snapshot' }]).read })
      .command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    t.ok('no_snapshot（Plus の新しい reason）も案内にする', noSnapshot.bodyNotice === chatBodyNotice('no_snapshot') && wordings.has(noSnapshot.bodyNotice));
    // restore_failed・復元が終わらない: 一覧は失敗のまま、チャットだけ案内
    const failed = await createStoppedCloudAccess({ read: scripted([{ state: 'restore_failed' }]).read })
      .command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    t.ok('restore_failed のチャットは案内つきの空', failed.messages.length === 0 && failed.bodyNotice === chatBodyNotice('restore_failed'));
    const stuck = await createStoppedCloudAccess({ read: scripted([{ state: 'restoring', retryAfter: 1 }]).read, wait: async () => {} })
      .command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    t.ok('復元が終わらないチャットも案内つきの空', stuck.messages.length === 0 && stuck.bodyNotice === chatBodyNotice('restoring'));
  }
  // ---- reason の無い空の messages は、今までどおり空の会話（案内なし）。本文があれば reason があっても本文を出す
  {
    const empty = await createStoppedCloudAccess({ read: scripted([{ state: 'ready', messages: [], total: 0 }]).read })
      .command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    t.ok('reason の無い空の messages は空の会話（案内なし）', empty.messages.length === 0 && !('bodyNotice' in empty));
    const noMessages = await createStoppedCloudAccess({ read: scripted([{ state: 'ready' }]).read })
      .command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    t.ok('messages の無い本文も案内なし', noMessages.messages.length === 0 && !('bodyNotice' in noMessages));
    const withBody = await createStoppedCloudAccess({ read: scripted([{ state: 'ready', reason: 'something_new', messages: [{ role: 'user', text: 'hi' }], total: 1 }]).read })
      .command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1' });
    t.ok('本文があれば reason があっても本文を出し、案内にしない', withBody.messages.length === 1 && !('bodyNotice' in withBody));
    // 古い側の読み足し・チャンネル・一覧は変えない
    const older = await createStoppedCloudAccess({ read: scripted([{ state: 'ready', reason: 'not_found' }]).read })
      .command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1', older: { before: 5, count: 50 } });
    t.ok('古い側の読み足しは案内を足さない', older.older === true && !('bodyNotice' in older));
    const lists = await createStoppedCloudAccess({ read: scripted([{ state: 'ready', reason: 'not_found' }]).read })
      .command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'listSessions', {}).then(() => null, error => error);
    t.ok('一覧は今までどおり失敗', lists?.code === 'stopped-read');
  }

  // ---- 動いているホストは stopped-read で読まない
  {
    const src = scripted([{ state: 'running' }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const e = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'listSessions', {}).then(() => null, (error) => error);
    t.ok('running は読み取りにせず失敗にする（呼び出し側が実行中のホストへつなぐ）', e?.code === 'host-not-stopped');
  }

  // ---- 履歴: 開いた会話だけ chat を読む。古い側は窓の番号を写す
  {
    const src = scripted([
      ({ params }) => (params.before === undefined
        ? { state: 'ready', messages: [{ i: 8 }, { i: 9 }], total: 10, nextBefore: 8 }
        : { state: 'ready', messages: [{ i: 6, role: 'assistant' }, { i: 7, role: 'user' }], total: 10, nextBefore: 6 }),
    ]);
    const access = createStoppedCloudAccess({ read: src.read });
    const first = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1', tail: 2 });
    t.ok('末尾を読む', first.messages.length === 2 && first.total === 10 && first.base === 8 && src.calls[0].kind === 'chat' && src.calls[0].params.sessionId === 's1');
    const older = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'loadSession', { sessionId: 's1', older: { before: 8, count: 2 } });
    t.ok('古い側を読む（窓の番号を写す）', older.older === true && older.messages.length === 2 && older.base === 6 && older.until === 8 && src.calls.length === 2);
    t.ok('chat 以外（lists）は読んでいない', src.calls.every((call) => call.kind === 'chat'));
    t.ok('読み足しの before は画面の番号のまま送る', src.calls[1].params.before === 8);
    t.ok('古い版のクラウドの行に backend が無ければ、返事は Pleiad Agent にする',
      older.messages[0].backend === 'pleiad-agent' && !older.messages[1].backend);
  }

  // ---- チャンネルの履歴
  {
    const src = scripted([{ state: 'ready', posts: [{ id: 'p1' }], total: 1, nextBefore: null }]);
    const access = createStoppedCloudAccess({ read: src.read });
    const page = await access.request('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'channels.read', { channelId: 'c1', threadId: 'th1' });
    t.ok('集計がない応答は空として扱う', Object.keys(page.summaries).length === 0);
    t.ok('channels.read は channel を読む', page.posts[0].id === 'p1' && src.calls[0].kind === 'channel' && src.calls[0].params.threadId === 'th1');
    const viaInvoke = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'invoke', { op: 'channels.read', args: { channelId: 'c1' } });
    t.ok('invoke に包まれた op も同じ読み取り', viaInvoke.posts[0].id === 'p1');
    const none = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'watchSession', { sessionId: 's1' });
    t.ok('止まっている間の見張りは何もしない', none === null);
    const refused = await access.command('hzzzzzzzzzzzzzzzzzzzzzzzzz', 'setModel', {}).then(() => null, (error) => error);
    t.ok('読み取りでない命令は通さない（書かない）', refused?.code === 'unsupported-stopped-read');
  }

  // ---- 口: 止まったクラウドの読み取りだけ stopped-read が答える
  const stoppedRows = scripted([({ kind }) => kind === 'chat'
    ? { state: 'ready', messages: [{ text: 'saved message' }], total: 1 }
    : { state: 'ready', sessions: [{ id: 's1' }], channels: [{ id: 'c1' }] }]);
  {
    // 書き込みは、止まっていれば起こしてから届く（起きたら ready になる）
    const subs = new Set();
    const plus = {
      connected: false, status: { state: 'cloud-stopped', host: { id: 'minezzzzzzzzzzzzzzzzzzzzzz', kind: 'cloud' } },
      subscribeStatus(fn) { subs.add(fn); return () => subs.delete(fn); },
      wakeCloud: async () => {
        plus.connected = true;
        plus.status = { state: 'ready', host: { id: 'minezzzzzzzzzzzzzzzzzzzzzz', kind: 'cloud' } };
        for (const fn of [...subs]) fn(plus.status);
        return true;
      },
    };
    const hosts = createHostConnections({
      local: plus, plus, localHostId: 'minezzzzzzzzzzzzzzzzzzzzzz', stoppedRead: createStoppedCloudAccess({ read: stoppedRows.read }),
    });
    const router = createHostRouter({ localHostId: () => 'minezzzzzzzzzzzzzzzzzzzzzz', hostConnections: hosts,
      localRequestHost: async (command, payload) => ({ command, payload }) });
    const writes = [
      { op: 'channels.create', args: { name: 'news' } },
      { op: 'bots.create', args: { name: 'Owl', backend: 'fake' } },
      { op: 'bots.update', args: { botId: 'b1', name: 'Fox' } },
    ];
    const rows = await router.requestHost('listSessions');
    const channels = await router.requestHost('invoke', { op: 'channels.list', args: {} });
    t.ok('自分のクラウドも停止中のまま会話とチャンネルを読める',
      rows[0]?.id === 's1' && channels.channels[0]?.id === 'c1' && hosts.hostConnection('minezzzzzzzzzzzzzzzzzzzzzz').state === 'cloud-stopped');
    const ownAgents = await router.requestHost('backends', {});
    t.ok('自分のクラウドも停止中のまま Pleiad エージェントの一覧を読める（起こさない）',
      ownAgents.length === 1 && ownAgents[0].id === 'pleiad-agent' && hosts.hostConnection('minezzzzzzzzzzzzzzzzzzzzzz').state === 'cloud-stopped');
    const replies = await Promise.all(writes.map(payload => router.requestHost('invoke', structuredClone(payload))));
    t.ok('自分のクラウドが停止中でも書き込みは起こしてから、引数を保って通常の要求として渡す',
      replies.every((reply, i) => reply.command === 'invoke' && isDeepStrictEqual(reply.payload, writes[i]))
      && hosts.hostConnection('minezzzzzzzzzzzzzzzzzzzzzz').state === 'ready');
    hosts.closeAll();
  }
  {
    // まだ一度も作っていないクラウド（freshCloud）はディスクが無いので stopped-read を呼ばず、送信時には起こして作る
    const subs = new Set();
    let readCalls = 0;
    let woke = 0;
    const plus = {
      connected: false,
      request: async () => ({}),
      status: { state: 'cloud-stopped', freshCloud: true, cloudEnabled: true, host: { id: 'cloud:new', kind: 'cloud' } },
      subscribeStatus(fn) { subs.add(fn); return () => subs.delete(fn); },
      wakeCloud: async () => {
        woke += 1;
        plus.connected = true;
        plus.status = { state: 'ready', freshCloud: false, cloudEnabled: true, host: { id: 'createdcloud'.padEnd(26, 'z'), kind: 'cloud' } };
        for (const fn of [...subs]) fn(plus.status);
        return true;
      },
    };
    const hosts = createHostConnections({
      local: plus, plus, localHostId: () => plus.status.host.id,
      stoppedRead: createStoppedCloudAccess({ read: async () => { readCalls += 1; throw new Error('404'); } }),
    });
    const router = createHostRouter({ localHostId: () => plus.status.host.id, hostConnections: hosts,
      localRequestHost: async (command, payload) => ({ command, payload }) });
    const conn = hosts.hostConnection(plus.status.host.id);
    t.ok('未作成のクラウドは canReadStopped が false で、stopped-read を呼ばない',
      conn.state === 'cloud-stopped' && conn.cloud === true && conn.canReadStopped === false && readCalls === 0);
    await settleForSend(conn);
    const created = await router.requestHost('newSession', { cwd: '' });
    t.ok('未作成のクラウドでも送信（newSession）時は wakeCloud を呼んで起動し、作成後に届ける',
      woke === 1 && !hosts.hostStateIfOpen(conn.hostId) && created.command === 'newSession' && readCalls === 0);
    hosts.closeAll();
  }
  const rawSent = [];
  const peer = {
    state: 'cloud-stopped', ready: null, generation: 1,
    onState: () => () => {},
    request: async (command, args) => { rawSent.push({ command, args }); return { sessionId: 'new' }; },
    subscribe: () => () => {},
  };
  const makeHosts = (stoppedRead) => createHostConnections({
    local: { connected: true, request: async () => ({}), subscribe: () => () => {} },
    desktop: { create: () => peer },
    isCloudHost: (id) => id === 'cloudzzzzzzzzzzzzzzsuqzjlw',
    stoppedRead,
  });
  {
    const hosts = makeHosts(createStoppedCloudAccess({ read: stoppedRows.read }));
    const cloud = hosts.hostConnection('cloudzzzzzzzzzzzzzzsuqzjlw');
    t.ok('止まったクラウドは cloud-stopped のまま（起こさない）で読める', cloud.state === 'cloud-stopped' && cloud.canReadStopped === true);
    const rows = await cloud.command('listSessions', {});
    t.ok('listSessions は stopped-read から出る・ホストへは送っていない', rows[0].id === 's1' && rawSent.length === 0);
    const channels = await cloud.request('channels.list', {});
    t.ok('channels.list も stopped-read から出る', channels.channels[0].id === 'c1' && rawSent.length === 0);
    const pc = hosts.hostConnection('pconezzzzzzzzzzzzzzzzzzzzz');
    t.ok('クラウドでない口は止まっていても読まない', pc.canReadStopped === false);
    hosts.closeAll();
  }
  {
    const hosts = makeHosts(null);
    const rejected = await hosts.hostConnection('cloudzzzzzzzzzzzzzzsuqzjlw').command('listSessions', {}).then(() => null, (error) => error);
    t.ok('stopped-read が無ければ今までどおり cloud-stopped の失敗', rejected?.state === 'cloud-stopped');
    hosts.closeAll();
  }

  // ---- ルーター: 読むのは起こさない・送るときだけ起こす
  {
    let woke = 0;
    const hosts = makeHosts(createStoppedCloudAccess({ read: stoppedRows.read }));
    const cloud = hosts.hostConnection('cloudzzzzzzzzzzzzzzsuqzjlw');
    cloud.wake = async () => { woke += 1; peer.state = 'ready'; return true; };
    const router = createHostRouter({ localRequestHost: async () => ({ local: true }), hostConnections: hosts, wakeReadyLimitMs: 50 });
    const listed = await router.requestHost('listSessions', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw' });
    t.ok('listSessions は起こさずに stopped-read から返る', listed[0].id === 's1' && woke === 0);
    const loaded = await router.requestHost('loadSession', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', sessionId: 's1' });
    t.ok('loadSession も起こさない', woke === 0 && loaded.messages[0]?.text === 'saved message');
    const read = await router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw', op: 'channels.list', args: {} });
    t.ok('invoke(channels.list) も起こさない', woke === 0 && read.channels[0].id === 'c1');
    const agents = await router.requestHost('backends', { hostId: 'cloudzzzzzzzzzzzzzzsuqzjlw' });
    t.ok('止まったクラウドのエージェント一覧（backends）も起こさず、Pleiad エージェント 1 件を返す', woke === 0 && agents.length === 1 && agents[0].id === 'pleiad-agent');
    hosts.closeAll();
  }

  // ---- 送りとの組み合わせ（止まったクラウドへ送ったら起こす）: 読みは起こさず、送りは 1 回だけ起こす。起こせなければ stopped-read の失敗にせず cloud-stopped
  {
    const sentRaw = [];
    const stoppedPeer = () => ({
      state: 'cloud-stopped', ready: null, generation: 1, listeners: new Set(),
      onState(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
      request: async (command, args) => { sentRaw.push({ command, args }); return { sessionId: 'new' }; },
      subscribe: () => () => {},
    });
    // 設定の保存（channels.update・call.setPagesPolicy）も送りと同じ。止まっていれば起こしてから届ける（開くだけでは起こさない）
    const sendingOps = [['channels.post', { channelId: 'c1', text: 'hi' }], ['channels.update', { channelId: 'c1', memo: 'm' }], ['call.setPagesPolicy', { channelId: 'c1', keep: false }]];
    for (const [op, opArgs, [label, wakes, expectReady]] of sendingOps.flatMap((o) => [['起こせたとき', true, true], ['起こせなかったとき', false, false]].map((c) => [...o, c]))) {
      sentRaw.length = 0;
      const p = stoppedPeer();
      const hosts = createHostConnections({
        local: { connected: true, request: async () => ({}), subscribe: () => () => {} },
        desktop: { create: () => p }, isCloudHost: () => true,
        stoppedRead: createStoppedCloudAccess({ read: stoppedRows.read }),
      });
      const cloud = hosts.hostConnection('cloudzzzzzzzzzzzzzz2bvbtnh');
      let woke = 0;
      cloud.wake = async () => { woke += 1; if (wakes) { p.state = 'ready'; for (const fn of [...p.listeners]) fn({ state: 'ready' }); } return wakes; };
      const router = createHostRouter({ localRequestHost: async () => ({}), hostConnections: hosts, wakeReadyLimitMs: 50 });
      await router.requestHost('listSessions', { hostId: 'cloudzzzzzzzzzzzzzz2bvbtnh' });
      t.ok(`${op} ${label}: 読みは起こさない`, woke === 0);
      const post = await router.requestHost('invoke', { hostId: 'cloudzzzzzzzzzzzzzz2bvbtnh', op, args: opArgs }).then(() => null, (error) => error);
      t.ok(`${op} ${label}: 1 回だけ起こす`, woke === 1);
      if (expectReady) t.ok(`${op} ${label}: 起こした後にホストへ届く（stopped-read には回さない）`, post === null && sentRaw.some((x) => x.command === 'invoke' && x.args.op === op));
      else t.ok(`${op} ${label}: cloud-stopped の失敗で、ホストへは届かない`, post?.state === 'cloud-stopped' && sentRaw.length === 0, String(post?.code));
      hosts.closeAll();
    }
  }
}
