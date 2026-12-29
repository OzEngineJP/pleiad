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
      storage, hostOf: () => app.host, changed() {}, generation: () => 1,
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

  const local = rig();
  const incoming = () => [json([['s', draft()], ['', draft()]]), null, channelRows];
  local.source.set(A, incoming());
  local.chats.replace('s', draft('l'));
  local.chats.replace('', draft('l'));
  local.channels.set(feed, { ...draft('l'), at: 3 });
  const stop = watchDrafts({ occupied: key => key === thread, restore() {} });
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
