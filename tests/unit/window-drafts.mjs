import { createConversationDrafts } from '../../web/ui/data/conversation-drafts.mjs';
import { collectWindowDrafts } from '../../web/window-drafts.mjs';
import { feedInputKey, takeChannelDrafts, watchDrafts } from '../../web/channels/ch-drafts.mjs';
import { DRAFT_STORE, feedDraftKey, threadDraftKey, parseDrafts } from '../../web/channels/ch-attach-model.mjs';

export const name = 'window-drafts';
export const title = 'リモートの窓から、主の画面の同じホスト・同じ場所へ書きかけを戻す';

const A = 'a'.repeat(26), B = 'b'.repeat(26);
const draft = (text = 'x') => ({ text, attached: [], revision: 'r', dirty: true, version: 2 });
const file = { path: '/fixture' };
const edit = { v: 1, id: 'e', stash: draft() };
const feed = feedDraftKey('c', A), thread = threadDraftKey('c', 't', A);
const json = JSON.stringify;

function rig() {
  const data = new Map();
  const source = new Map();
  const sent = [];
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, text) => data.set(key, text),
  };
  const app = { data, storage, source, sent, host: A, calls: 0, crash: false };
  const bridge = {
    windowDrafts(hostId, owner, saved) {
      app.calls++;
      const values = source.get(hostId);
      if (!saved) return { values: values.slice(), port: 1 };
      if (app.crash) throw new Error('interrupted');
      saved.changes.forEach((change, i) => {
        if (change && values[i] === change.before) values[i] = change.after;
      });
    },
  };
  app.restart = () => {
    app.channels = parseDrafts(storage.getItem(DRAFT_STORE));
    app.chats = createConversationDrafts({
      storage, hostOf: () => app.host, plusHosts: () => app.hosts ?? [], changed() {}, generation: () => 1,
      request: async args => { sent.push(args); },
    });
  };
  app.restart();
  app.collect = (hostId = A, ready = { screenOwner: '' }, current = () => true) => collectWindowDrafts({
    bridge, hostId, ready, current, chats: app.chats,
    channels(id, raw) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
      Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
      try { return takeChannelDrafts(id, raw, app.channels); }
      finally {
        if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
        else delete globalThis.localStorage;
      }
    },
  });
  return app;
}

export default async function (t) {
  const app = rig();
  const channelRows = json([['ch:c', { ...draft(''), attached: [file], at: 1 }], ['th:c:t', { ...draft(), edit, at: 2 }]]);
  const rows = [json([['s', { ...draft(), edit }], ['', draft('n')], ['bad', { text: 4 }], ['other', { ...draft(), hostId: B }]]),
    json({ owner: 'one', parked: { two: { ...draft(''), attached: [file], dirty: false } } }), channelRows];
  app.source.set(A, rows);
  await app.collect(A, {});
  await app.collect(A, { screenOwner: null });
  t.ok('印を送らない版・本人の確認中は窓を読まない', app.calls === 0);
  await app.collect(A, undefined, () => false);
  t.ok('読んでいる間に接続が替わったら使わない', !app.chats.get('s') && !app.channels.size);
  await app.collect();
  t.ok('会話の編集中の分と脇の書きかけを保つ', app.chats.get('s')?.edit?.stash?.text === edit.stash.text);
  t.ok('読めない行・別ホストの行は元だけに残る', JSON.parse(rows[0]).length === 2 && !app.chats.get('bad') && !app.chats.get('other'));
  t.ok('新しいチャットは該当のホストでだけ戻る', !app.chats.selectBlank(B, 'one') && !app.chats.get('') && app.chats.selectBlank(A, 'one') && app.chats.get('')?.text === 'n');
  app.chats.selectBlank(A, 'two');
  t.ok('退避していた別のワークスペースの添付だけの分も戻る', app.chats.get('')?.attached[0]?.path === file.path && !Object.keys(JSON.parse(rows[1]).parked).length);
  t.ok('流れの添付とスレッドの編集をそれぞれ戻す', app.channels.get(feed)?.attached.length === 1 && app.channels.get(thread)?.edit?.id === edit.id && !rows[2]);
  app.source.set(B, [json([['s', draft('b')]]), null, channelRows]);
  await app.collect(B);
  t.ok('共有の流れも投稿先ごとに開く', feedInputKey('c', null, B, app.channels) === feedDraftKey('c', B)
    && feedInputKey('c', null, A, app.channels) === feed);
  app.host = B;
  t.ok('同じ ID の別の PC で混ざらない', app.chats.get('s')?.text === 'b' && app.channels.size === 4);
  await app.chats.flush();
  t.ok('実際の保存先は元の会話とホスト。新しいチャットを送らない', app.sent.length === 2 && app.sent.every(d => d.sessionId === 's' && d.text === (d.hostId === A ? 'x' : 'b')));
  app.host = A;
  t.ok('先の PC に戻っても元の会話', app.chats.get('s')?.text === 'x');

  // 窓で書く → 主の画面で同じ内容を読む → 主の画面で送る → つなぎ直す。
  for (const dirty of [false, true]) {
    const same = rig();
    const hostCopy = { ...draft(), dirty };
    same.source.set(A, [json([['s', hostCopy]]), null, null]);
    same.chats.replace('s', { ...hostCopy, dirty: false, revision: 'other' });
    await same.collect();
    t.ok('同じ会話を主の画面で読んだら元を片付ける dirty=' + dirty, !same.source.get(A)[0] && same.chats.get('s').revision === 'other');
    await same.chats.write('s', draft(''));
    await same.collect();
    t.ok('送った会話は再接続で戻らない dirty=' + dirty, !same.chats.get('s')?.text);
  }
  const clean = rig();
  clean.source.set(A, [json([['s', { ...draft(), dirty: false }], ['u', { ...draft(), dirty: undefined }],
    ['', { ...draft(), dirty: false }]]), null, null]);
  await clean.collect();
  clean.chats.selectBlank(A, '');
  t.ok('ホストに保存済みの会話だけは窓から消して主の欄に足さない', !clean.chats.get('s') && !clean.source.get(A)[0]);
  t.ok('保存状態の無い会話と新しいチャットは引き継ぐ', Boolean(clean.chats.get('u') && clean.chats.get('')));

  const duplicates = rig();
  function incomingCopies() {
    return [json([['s', { ...draft(), edit }], ['', draft()]]), json({ owner: '', parked: { w: draft() } }),
      json([['ch:c', { ...draft(), at: 1 }], ['th:c:t', { ...draft(), at: 2 }]])];
  }
  duplicates.source.set(A, incomingCopies());
  await duplicates.collect();
  duplicates.source.set(A, incomingCopies());
  duplicates.chats.replace('s', { ...draft(), edit, revision: 'next' });
  duplicates.chats.replace('', { ...draft(), revision: 'next' });
  duplicates.channels.get(feed).at++;
  duplicates.channels.get(thread).at++;
  await duplicates.collect();
  t.ok('ホスト付きの会話・新しいチャット・流れ・スレッドは版や時刻が違っても片付ける',
    !duplicates.source.get(A)[0] && !duplicates.source.get(A)[2] && !JSON.parse(duplicates.source.get(A)[1]).parked.w);
  const screen = rig();
  const hosts = screen.chats;
  hosts.replace('', { ...draft('first'), hostId: A });
  hosts.selectBlank(B, 'one');
  t.ok('別のホストで新規チャットを開くと前のホストの本文は出ない', !hosts.get(''));
  hosts.replace('', { ...draft('second'), hostId: B });
  hosts.selectBlank(A, 'one');
  t.ok('元のホストに戻すとその本文が残る', hosts.get('')?.text === 'first');
  hosts.selectBlank(B, 'two');
  t.ok('同じホストでも別のワークスペースでは出さない', !hosts.get(''));
  hosts.selectBlank(B, 'one');
  t.ok('同じホストとワークスペースでだけもう一方の本文が戻る', hosts.get('')?.text === 'second');
  const cloud = 'c'.repeat(26);
  screen.hosts = [{ id: A }, { id: B, status: 'offline' }, { id: cloud, kind: 'cloud' }];
  hosts.selectBlank(cloud, 'one');
  t.ok('一覧に残るオフラインのホストの分は引き取らない', !hosts.get(''));
  screen.hosts = screen.hosts.filter(h => h.id !== B);
  hosts.selectBlank(cloud, 'two');
  t.ok('作り直したクラウドでも別のワークスペースから引き取らない', !hosts.get(''));
  hosts.selectBlank(cloud, 'one');
  t.ok('ホスト別の鍵にある分も作り直したクラウドで戻る', hosts.get('')?.text === 'second' && hosts.get('').hostId === cloud);
  const moving = hosts.get('');
  hosts.moveBlank(A, 'one');
  await hosts.write('', { ...moving, hostId: A });
  screen.restart();
  screen.chats.selectBlank(A, 'one');
  t.ok('ホスト別の欄から送り先を替えて開き直すと編集中の本文が優先される', screen.chats.get('')?.text === 'second');
  screen.chats.selectBlank(cloud, 'one');
  t.ok('移す前のホストで新規チャットを開いても移した本文は出ない', !screen.chats.get(''));

  const blanks = rig();
  blanks.data.set('pleiad-blank-drafts-v1', json({ owner: '', parked: { w: { ...draft(), dirty: false } } }));
  blanks.chats.replace('', { ...draft(), revision: 'local' });
  blanks.source.set(A, [json([['', draft()]]), json({ owner: '', parked: { w: draft() } }), null]);
  await blanks.collect();
  t.ok('新しいチャットの手元の欄と退避中の欄も内容で照合する', !blanks.source.get(A)[0]
    && !JSON.parse(blanks.source.get(A)[1]).parked.w && blanks.chats.get('').revision === 'local');

  const different = rig();
  different.source.set(A, incomingCopies());
  different.chats.replace('s', draft());
  different.chats.replace('', { ...draft(), attached: [file] });
  different.channels.set(thread, { ...draft(), edit, at: 1 });
  await different.collect();
  t.ok('本文だけ同じでも添付・編集が違う分は残す', JSON.parse(different.source.get(A)[0]).length === 2 && JSON.parse(different.source.get(A)[2]).length === 1);

  // サーバーから読み込んだだけのスレッド。端末の入れ物はまだ空。
  const visible = rig();
  const raw = json([['th:c:t', { ...draft(), at: 1 }]]);
  visible.source.set(A, [null, null, raw]);
  let restored = false;
  const unwatch = watchDrafts({ occupied: key => key === thread && { ...draft(), at: 3 }, restore() { restored = true; } });
  try {
    const write = visible.storage.setItem;
    visible.storage.setItem = () => {};
    await visible.collect();
    t.ok('開いた欄と同じでも読み戻せるまで窓に残す', visible.source.get(A)[2] === raw && !visible.channels.size);
    visible.storage.setItem = write;
    await visible.collect();
    t.ok('開いた欄と同じ分を端末に保存し、欄は描き直さない', !visible.source.get(A)[2] && !restored
      && parseDrafts(visible.data.get(DRAFT_STORE)).has(thread));
  } finally { unwatch(); }
  visible.channels.delete(thread);
  visible.data.delete(DRAFT_STORE);
  await visible.collect();
  t.ok('送ったスレッドは再接続で戻らない', !visible.channels.has(thread));

  const local = rig();
  const incoming = () => [json([['s', draft()], ['', draft()]]), null, channelRows];
  local.source.set(A, incoming());
  local.chats.replace('s', draft('l'));
  local.chats.replace('', draft('l'));
  local.channels.set(feed, { ...draft('l'), at: 3 });
  const stop = watchDrafts({ occupied: key => key === thread ? draft('l') : null, restore() {} });
  try { await local.collect(); } finally { stop(); }
  t.ok('手元と打鍵中の欄を優先し、元を消さない', local.chats.get('s').text === 'l' && local.channels.size === 1 && json(local.source.get(A)) === json(incoming()));
  local.chats.discard('s');
  local.chats.discard('');
  local.channels.clear();
  await local.collect();
  t.ok('手元が空になった次の機会に入る', local.source.get(A).every(v => !v) && local.chats.get('s')?.text === 'x' && local.channels.size === 2);

  for (const mode of ['throw', 'silent']) {
    const blocked = rig();
    blocked.source.set(A, incoming());
    blocked.storage.setItem = () => { if (mode === 'throw') throw new Error('full'); };
    await blocked.collect();
    t.ok('例外・読み戻し失敗なら元だけに残す ' + mode, json(blocked.source.get(A)) === json(incoming()) && !blocked.chats.get('s') && !blocked.channels.size);
  }
  const restart = rig();
  restart.source.set(A, incoming());
  restart.crash = true;
  await restart.collect();
  restart.restart();
  restart.crash = false;
  await restart.chats.flush();
  await restart.collect();
  t.ok('書いた直後の終了でも次回は同じ版を認めて元を片付ける', restart.source.get(A).every(v => !v) && JSON.parse(restart.data.get('pleiad-drafts-v1')).length === 2 && restart.channels.size === 2);
  restart.chats.discard('s');
  restart.chats.selectBlank(A, '');
  restart.chats.discard('');
  restart.channels.clear();
  restart.data.delete(DRAFT_STORE);
  restart.restart();
  await restart.collect();
  restart.chats.selectBlank(A, '');
  t.ok('送って空にした後に復活しない', !restart.chats.get('s') && !restart.chats.get('') && !restart.channels.size);
}
