// スレッドの「中断」の確かめが数える「一緒に止まる動いている子」の範囲（web/channels/stop-scope.mjs）。
// 止める側（core/bots/dispatch.mjs の derivedThreads）と同じ範囲 = このスレッドの bot の会話 + 派生のスレッド（origin で辿れる。孫も）の bot の会話。
// 派生のスレッドの bot が委譲した子が走っているのに、確かめに「動いている子」の行が出ない（数えない）ことが無いように。
import { readFileSync } from 'node:fs';
import { derivedThreadRows, derivedSessionIds } from '../../web/channels/stop-scope.mjs';
import { liveDelegatedCount, workItems } from '../../web/background-model.mjs';
import { readRemoteStop, staleNoticeKey } from '../../web/channels/stop-read.mjs';

export const name = 'thread-stop-scope';
export const title = 'スレッドの中断の確かめが数える子の範囲: 派生のスレッド（孫も）の bot の会話を含め、止める側の範囲と揃える';

const row = (threadId, origin, sessions, channelId = 'c1') => ({ channelId, threadId, origin: origin ? { channelId: origin.channelId ?? channelId, threadId: origin.threadId } : undefined, sessions });
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

export default async function(t) {
  // 開いているスレッド P。P から bot が起こした D1、D1 から起こした D2（孫）。別の流れの U。別のチャンネルの X（origin は P と同じ名前）
  const rows = [
    row('P', null, { owl: 's-p-owl' }),
    row('D1', { threadId: 'P' }, { owl: 's-d1-owl', fox: 's-d1-fox' }),
    row('D2', { threadId: 'D1' }, { owl: 's-d2-owl' }),
    row('U', { threadId: 'Q' }, { owl: 's-u-owl' }),
    row('X', { channelId: 'c2', threadId: 'P' }, { owl: 's-x-owl' }, 'c2'),
    row('Y', { channelId: 'c2', threadId: 'P' }, { owl: 's-y-owl' }),   // 同じチャンネルの行でも origin が別のチャンネルのもの
  ];
  t.ok('派生のスレッドは origin で辿れるものを孫まで拾う（別の流れ・別のチャンネルの origin は拾わない）',
    derivedThreadRows(rows, 'c1', 'P').map((r) => r.threadId).join() === 'D1,D2');
  t.ok('派生のスレッドの bot の会話の id を全部集める（開いているスレッド自身の会話は入れない）',
    derivedSessionIds(rows, 'c1', 'P').sort().join() === 's-d1-fox,s-d1-owl,s-d2-owl');
  t.ok('派生が無いスレッド・索引がまだ無い間は空', derivedSessionIds(rows, 'c1', 'D2').length === 0 && derivedSessionIds(undefined, 'c1', 'P').length === 0 && derivedSessionIds([], 'c1', 'P').length === 0);
  const loop = [row('A', { threadId: 'B' }, { owl: 's-a' }), row('B', { threadId: 'A' }, { owl: 's-b' })];
  t.ok('origin が輪になっていても止まり、1 度ずつ拾う', derivedThreadRows(loop, 'c1', 'A').map((r) => r.threadId).join() === 'B');
  t.ok('会話の無い bot の行（null・空）は拾わない', derivedSessionIds([row('P', null, {}), row('D', { threadId: 'P' }, { owl: null, fox: '' , ant: 's-ant' })], 'c1', 'P').join() === 's-ant');

  // 数え方: 範囲の根の会話から委譲した、動いている子だけ。開いているスレッドの会話だけを根にすると、派生のスレッドの子は数えない（直す前の数え方）
  const tasks = [
    { taskId: 'own-child', parentSessionId: 's-p-owl', sessionId: 'k1', createdAt: 1, status: 'completed' },
    { taskId: 'derived-child', parentSessionId: 's-d1-owl', sessionId: 'k2', createdAt: 2, status: 'running' },
    { taskId: 'grand-derived-child', parentSessionId: 's-d2-owl', sessionId: 'k3', createdAt: 3, status: 'running' },
    { taskId: 'unrelated-child', parentSessionId: 's-u-owl', sessionId: 'k4', createdAt: 4, status: 'running' },
  ];
  const count = (roots) => liveDelegatedCount(workItems({ roots, tasks, scoped: true, waiting: () => false }));
  const own = ['s-p-owl'];
  t.ok('このスレッドの bot の会話だけを根にすると、派生のスレッドの子は 0 件（直す前の数え方）', count(own) === 0);
  t.ok('派生のスレッド（孫も）の bot の会話を根に足すと、その子が数えられる。別の流れの子は数えない',
    count([...own, ...derivedSessionIds(rows, 'c1', 'P')]) === 2);

  // 配線: 確かめが数える範囲に、派生のスレッドの会話を足した範囲（stopScope）を渡している
  const thread = read('web/channels/thread.mjs');
  t.ok('thread.mjs: liveChildren は stopScope（派生を足した範囲）で数え、stopScope は stop-scope.mjs の derivedSessionIds を使う',
    /import \{ derivedSessionIds \} from '\.\/stop-scope\.mjs'/.test(thread)
    && /const stopScope = \{[\s\S]*?derivedSessionIds\(viewsRemoteHost\(\) \? remoteRows\(\) \?\? \[\] : host\.state\?\.threadIndex\?\.threads \?\? \[\], S\.channelId, S\.threadId\)[\s\S]*?\}/.test(thread)
    && /liveChildren: \(\) => \(viewsRemoteHost\(\) && !remoteRows\(\) \? 0 : liveDelegatedCount\([^)]*host\.background\.items\(stopScope\)/.test(thread)
    && !/liveChildren: \(\) => .*host\.background\.items\(scope\)/.test(thread));

  // ほかのホストのスレッド: 手元の索引にそのスレッドは無いので、派生のスレッドはそのホストの索引から辿る。読めなければ子の数は出さない（0）
  t.ok('thread.mjs: ほかのホストを見ているときの範囲は、そのホストの索引（readStopMark が読む remoteIndex）から。読めていなければ 0（一文を出さない）',
    /const viewsRemoteHost = \(\) => Boolean\(host\.viewHostId\?\.\(\)\)/.test(thread)
    && /remoteIndex\?\.hostId === hostId && remoteIndex\.channelId === S\.channelId \? remoteIndex\.threads : null/.test(thread)
    && /remoteIndex = index \? \{ hostId, channelId, threads: index \} : null/.test(thread)
    && /remoteIndex = null; composer\.setStop\(\)/.test(thread));
  t.ok('thread.mjs: 確かめを開いたとき（入力欄の readStopMark）ほかのホストなら読み直し、印（liveSince）だけを新しくする。手元のスレッドは読み直さない（null）',
    /readStopMark: \(\) => readStopMark\(\)/.test(thread)
    && /const hostId = host\.viewHostId\?\.\(\);\s*if \(!hostId \|\| !S\.threadId \|\| !S\.thread\) return null;/.test(thread)
    && /S\.thread\.liveSince = liveSince;/.test(thread) && !/S\.thread = \{[^}]*\.\.\.fresh/.test(thread));
  t.ok('thread.mjs: 止めても何も止まらなかった（stale）なら、黙って閉じず知らせを出す', /if \(out\?\.stale\) composer\.say\(t\(staleNoticeKey\(out, isWorking\(\)\)\)\)/.test(thread));
  const index = read('web/channels/index.mjs');
  // main には複数ホストが無いので、口は常に null を返す（stage2 は面の移動で変わる host.viewHostId = () => viewHostId）
  t.ok('index.mjs: 部品へ「今見ている面がほかのホストか」を渡す（host.viewHostId）', /host\.viewHostId = \(\) => null;/.test(index));
  // main のスレッドの入力欄は JS（web/channels/thread-composer.mjs。stage2 の React の ChannelComposer.tsx は無い）
  const composer = read('web/channels/thread-composer.mjs');
  t.ok('入力欄: 読み直しの結果（印・取れなければ印なし）を待ってから止める。取れなければ印なしで止める（何も止めずに閉じない）',
    /readStopMark = \(\) => null/.test(composer) && /\(\) => \{ if \(ticket === askTicket\) askedMark = null; \}/.test(composer) && /onStop\(askedMark \?\? undefined\)/.test(composer));

  // 読み直し（web/channels/stop-read.mjs）。印は開いたときの画面の状態ではなく、そのホストの今のスレッドから
  const calls = [];
  const hostWith = (handlers) => (hostId, op, args) => { calls.push([hostId, op, args]); return handlers[op]?.(args) ?? Promise.reject(new Error(`no ${op}`)); };
  const run = (invokeOn, timeoutMs = 1000) => readRemoteStop({ invokeOn, hostId: 'pc-b', channelId: 'c1', threadId: 'P', timeoutMs });
  const fresh = await run(hostWith({
    'channels.read': async () => ({ posts: [], threads: [{ threadId: 'Q', liveSince: { owl: 1 } }, { threadId: 'P', state: 'working', liveSince: { owl: 222 } }] }),
    'channels.threads': async () => ({ threads: rows, totals: {} }),
  }));
  t.ok('そのホストの今の印と索引を読む（そのホストへ、チャンネルとスレッドを指して）',
    fresh.liveSince.owl === 222 && fresh.index === rows
    && calls.every(([hostId]) => hostId === 'pc-b') && calls.some(([, op, a]) => op === 'channels.read' && a.channelId === 'c1' && a.threadId === 'P')
    && calls.some(([, op, a]) => op === 'channels.threads' && a.channelId === 'c1' && a.all === true));
  const noIndex = await run(hostWith({ 'channels.read': async () => ({ threads: [{ threadId: 'P', liveSince: { owl: 5 } }] }), 'channels.threads': () => Promise.reject(new Error('boom')) }));
  t.ok('索引だけ読めなければ index: null（印は取れる。子の数は数えられないので出さない）', noIndex.liveSince.owl === 5 && noIndex.index === null);
  const idle = await run(hostWith({ 'channels.read': async () => ({ threads: [{ threadId: 'P', state: 'idle' }] }), 'channels.threads': async () => ({ threads: [] }) }));
  t.ok('走っていなければ印は空', Object.keys(idle.liveSince).length === 0);
  const fails = async (invokeOn, timeoutMs) => run(invokeOn, timeoutMs).then(() => 'resolved', (e) => e.message);
  t.ok('スレッドの行が無ければ reject（呼び手は印なしで止める）', (await fails(hostWith({ 'channels.read': async () => ({ threads: [] }), 'channels.threads': async () => ({ threads: [] }) }))) === 'thread not found');
  t.ok('読めなければ reject', (await fails(hostWith({ 'channels.read': () => Promise.reject(new Error('unreachable')), 'channels.threads': async () => ({ threads: [] }) }))) === 'unreachable');
  t.ok('つなぐ口が無く同期で投げても reject（押した操作を壊さない）', (await fails(() => { throw new Error('No remote transport'); })) === 'No remote transport');
  t.ok('遅いホストは待ち続けず、上限を過ぎたら reject', (await fails(hostWith({ 'channels.read': () => new Promise(() => {}), 'channels.threads': () => new Promise(() => {}) }), 20)) === 'timeout');

  // stale の知らせ: 応答が替わった（今も working）か、すでに終わっていたか
  t.ok('stale の知らせ: 今も working なら「入れ替わった」、そうでなければ「すでに終わっていた」',
    staleNoticeKey({ state: 'working' }, false) === 'ui:interrupt.confirm.stale' && staleNoticeKey({ state: 'idle' }, true) === 'ui:interrupt.confirm.ended'
    && staleNoticeKey({}, true) === 'ui:interrupt.confirm.stale' && staleNoticeKey(undefined, false) === 'ui:interrupt.confirm.ended');
  const ui = JSON.parse(read('web/locales/ja/ui.json'));
  const en = JSON.parse(read('web/locales/en/ui.json'));
  const dig = (o, key) => key.split('.').reduce((v, k) => v?.[k], o) ?? o[key];
  t.ok('知らせの文言が日本語・英語にある', ['interrupt.confirm.stale', 'interrupt.confirm.ended'].every((k) => typeof dig(ui, k) === 'string' && typeof dig(en, k) === 'string' && dig(ui, k) && dig(en, k)));
}
