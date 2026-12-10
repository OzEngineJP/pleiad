// 投稿の削除と「元に戻す」（web/channels/post-removal.mjs。承認済み 2026-12-11、モック message-edit-delete の案 A）
//   - 押した瞬間に列から消し、6 秒の知らせの［元に戻す］で戻す。ホストへ送るのは知らせがボタンを押されずに閉じたとき
//   - 送れなかったら列に戻して理由を知らせる。読み直した列でも、送る前のものは消えたまま
//   - 末尾に続く消えた投稿は畳み、途中の消えた投稿は「削除された投稿」の行で残す
import { removePost, watchRemovals, pendingRemoval, maskPending, shownRows, flushRemovals, UNDO_MS } from '../../web/channels/post-removal.mjs';
import { N } from '../lib/dom-stub.mjs';
import { t as tr } from '../../web/i18n.mjs';

export const name = 'post-removal';
export const title = '投稿の削除: すぐ消して 6 秒の間は元に戻せる・閉じてからホストへ送る・送れなければ戻す・末尾の消えた投稿は畳む（DOM の代役）';

/** 時計の代役。advance で進めた分だけタイマーが鳴る */
function fakeClock() {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers = new Map(); let now = 0, seq = 0;
  globalThis.setTimeout = (fn, ms = 0) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; };
  globalThis.clearTimeout = id => { timers.delete(id); };
  return {
    advance(ms) { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); } },
    restore() { globalThis.setTimeout = real.setTimeout; globalThis.clearTimeout = real.clearTimeout; },
  };
}

/** 送り先の代役。fail を立てると断る */
function fakeHost() {
  const calls = [];
  const host = { calls, fail: null, invoke: async (op, args) => { calls.push({ op, ...args }); if (host.fail) throw new Error(host.fail); return { ok: true }; } };
  return host;
}

// 送る口の約束が片付くまで待つ（setTimeout は代役なので setImmediate で回す）
const settled = () => new Promise((resolve) => setImmediate(resolve));
const ids = (rows) => rows.map((p) => p.id).join();

export default async function (t) {
  // ---- 描く行（shownRows）
  const a = { id: 'a' }, b = { id: 'b', deletedAt: 1 }, c = { id: 'c' }, d = { id: 'd', deletedAt: 2 }, e = { id: 'e', deletedAt: 3 };
  const list = [a, b, c];
  t.ok('途中の消えた投稿は行を残す（「削除された投稿」）', ids(shownRows([a, b, c])) === 'a,b,c');
  t.ok('末尾に続く消えた投稿は畳む（2 つ続けば 2 つとも）', ids(shownRows([a, b, c, d, e])) === 'a,b,c');
  t.ok('何も畳まなければ同じ配列を返す（列を書き換えない）', shownRows(list) === list);
  t.ok('全部消えていれば何も描かない', shownRows([b, d]).length === 0);
  t.ok('keep が真のもの（返信のある投稿・スレッドの根）は末尾でも残し、その手前も残す', ids(shownRows([a, b, d], (p) => p.id === 'd')) === 'a,b,d');
  t.ok('keep は畳む側の端から見る（末尾の keep の無い消えた投稿だけ畳む）', ids(shownRows([a, d, e], (p) => p.id === 'd')) === 'a,d');

  const saved = { body: document.body, querySelector: document.querySelector };
  const clock = fakeClock();
  const seen = [];
  const unwatch = watchRemovals({
    hide: (entry) => seen.push(`hide:${entry.post.id}`),
    restore: (entry, { failed }) => seen.push(`restore:${entry.post.id}:${failed ? 'failed' : 'undo'}`),
  });
  try {
    const body = new N('body');
    document.body = body;
    document.querySelector = selector => selector === 'dialog[open]' ? null : body.querySelector(selector);
    const toast = () => body.querySelector('.file-toast');
    const toastText = () => toast()?.querySelector('.file-toast-text')?.textContent;

    // ---- 押した瞬間に消える・知らせに［元に戻す］
    const host = fakeHost();
    removePost({ invoke: host.invoke, channelId: 'c1', post: { id: 'p1', text: '消す投稿' } });
    t.ok('押した瞬間に列へ消す合図（確かめは出さない）', seen.join() === 'hide:p1');
    t.ok('知らせは「投稿を削除しました」で、［元に戻す］が付く',
      toast()?.hidden === false && toastText() === tr('channels:feed.deletedToast') && toast().querySelector('.file-toast-action')?.textContent === tr('channels:feed.undo')
      && tr('channels:feed.deletedToast') !== 'channels:feed.deletedToast', toastText());
    t.ok('送る前は送る前の印がある（読み直した列に消えたまま描くため）', pendingRemoval('p1'));
    t.ok('知らせが出ている間はホストへ送らない', host.calls.length === 0);

    // ---- 読み直した列
    const reread = [{ id: 'p0' }, { id: 'p1' }, { id: 'p2', deletedAt: 9 }];
    maskPending(reread);
    t.ok('読み直した列でも、送る前のものは消えた印（deletedAt）を付ける。ほかは変えない',
      typeof reread[1].deletedAt === 'number' && reread[0].deletedAt === undefined && reread[2].deletedAt === 9);
    t.ok('同じ投稿をもう一度押しても重ねない', (removePost({ invoke: host.invoke, channelId: 'c1', post: { id: 'p1' } }), seen.join() === 'hide:p1'));

    // ---- 元に戻す
    clock.advance(UNDO_MS - 1);
    t.ok('6 秒より前は知らせが出たまま', UNDO_MS === 6000 && toast().hidden === false && host.calls.length === 0);
    toast().querySelector('.file-toast-action').click();
    await settled();
    clock.advance(60000);
    await settled();
    t.ok('［元に戻す］で列に戻し、ホストへは送らない', seen.join() === 'hide:p1,restore:p1:undo' && host.calls.length === 0 && !pendingRemoval('p1'));

    // ---- 6 秒たって閉じたら送る
    seen.length = 0;
    removePost({ invoke: host.invoke, channelId: 'c1', post: { id: 'p2' } });
    clock.advance(UNDO_MS);
    await settled();
    t.ok('知らせが閉じたら channels.delete を 1 度だけ送る', JSON.stringify(host.calls) === '[{"op":"channels.delete","channelId":"c1","postId":"p2"}]' && seen.join() === 'hide:p2' && !pendingRemoval('p2'));

    // ---- ✕ で閉じても送る
    host.calls.length = 0; seen.length = 0;
    removePost({ invoke: host.invoke, channelId: 'c1', post: { id: 'p3' } });
    toast().querySelector('.file-toast-close').click();
    await settled();
    t.ok('✕ で閉じたら、その場で送る', host.calls.map((x) => x.postId).join() === 'p3');

    // ---- 続けて消す: 前のものはその場で送り、後のものは自分の 6 秒を待つ
    host.calls.length = 0; seen.length = 0;
    removePost({ invoke: host.invoke, channelId: 'c1', post: { id: 'p4' } });
    removePost({ invoke: host.invoke, channelId: 'c1', post: { id: 'p5' } });
    await settled();
    t.ok('続けて消すと、前の知らせが替わった時点で前のものを送る', host.calls.map((x) => x.postId).join() === 'p4' && pendingRemoval('p5'));
    toast().querySelector('.file-toast-action').click();
    await settled();
    t.ok('後の［元に戻す］は後のものだけ戻す', seen.join() === 'hide:p4,hide:p5,restore:p5:undo' && host.calls.length === 1);

    // ---- 送れなかったら戻して理由を知らせる
    host.calls.length = 0; seen.length = 0;
    host.fail = 'もう無い投稿です';
    removePost({ invoke: host.invoke, channelId: 'c1', post: { id: 'p6' } });
    clock.advance(UNDO_MS);
    await settled();
    t.ok('送れなかったら列に戻す（failed）', seen.join() === 'hide:p6,restore:p6:failed' && !pendingRemoval('p6'));
    t.ok('理由を知らせる（「削除できませんでした: 理由」）', toast().hidden === false && toastText() === tr('channels:feed.deleteFailed', { error: 'もう無い投稿です' }) && toastText().includes('もう無い投稿です'), toastText());
    clock.advance(4000);
    host.fail = null;

    // ---- 送る前のものをまとめて送る（ページを離れるとき）
    host.calls.length = 0;
    removePost({ invoke: host.invoke, channelId: 'c2', post: { id: 'p7' } });
    await flushRemovals();
    t.ok('ページを離れるときは、送る前のものをその場で送る', host.calls.map((x) => `${x.channelId}/${x.postId}`).join() === 'c2/p7' && !pendingRemoval('p7'));
    clock.advance(UNDO_MS);
    await settled();
    t.ok('送ったあとに知らせが閉じても、重ねて送らない', host.calls.length === 1);

    // ---- 押した時の送り先へ送る（別のホストのチャンネル）
    const other = fakeHost();
    removePost({ invoke: other.invoke, channelId: 'c3', post: { id: 'p8' } });
    clock.advance(UNDO_MS);
    await settled();
    t.ok('押した時に渡した送り先へ送る', other.calls.map((x) => x.postId).join() === 'p8' && host.calls.length === 1);
  } finally {
    unwatch();
    await flushRemovals();
    clock.restore();
    document.body = saved.body; document.querySelector = saved.querySelector;
  }
}
