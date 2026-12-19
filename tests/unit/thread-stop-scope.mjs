import { withChannel } from '../lib/channels-page.mjs';
// スレッドの「中断」の確かめが数える「一緒に止まる動いている子」の範囲（web/channels/stop-scope.mjs）。
// 止める側（core/bots/dispatch.mjs の derivedThreads）と同じ範囲 = このスレッドの bot の会話 + 派生のスレッド（origin で辿れる。孫も）の bot の会話。
// 派生のスレッドの bot が委譲した子が走っているのに、確かめに「動いている子」の行が出ない（数えない）ことが無いように。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDispatcher } from '../../core/bots/dispatch.mjs';
import ui from '../../web/locales/ja/ui.json' with { type: 'json' };
import en from '../../web/locales/en/ui.json' with { type: 'json' };
import { derivedThreadRows, derivedSessionIds } from '../../web/channels/stop-scope.mjs';
import { liveDelegatedCount, workItems } from '../../web/background-model.mjs';
import { readRemoteStop, staleNoticeKey } from '../../web/channels/stop-read.mjs';

export const name = 'thread-stop-scope';
export const title = 'スレッドの中断の確かめが数える子の範囲: 派生のスレッド（孫も）の bot の会話を含め、止める側の範囲と揃える';

const row = (threadId, origin, sessions, channelId = 'c1') => ({ channelId, threadId, origin: origin ? { channelId: origin.channelId ?? channelId, threadId: origin.threadId } : undefined, sessions });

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

  const background = {
    mount() {}, paint() {}, watch() {}, subscribe() {},
    items: scope => workItems({ roots: [...scope.sessions()], tasks, scoped: true, waiting: () => false }),
  };
  await withChannel(async ({ composers, calls }) => {
    const { options } = composers[1];
    t.ok('中断確認は孫の委譲まで数える', options.liveChildren() === 2);
    t.ok('手元の中断確認は読み直さない', options.readStopMark() === null);
    await options.onStop(options.stopMark());
    const stop = calls.find(c => c.op === 'channels.stopThread')?.args;
    t.ok('同じ根と開始時刻を指定して止める', stop?.channelId === 'c1' && stop.threadId === 'P' && stop.turns.owl === 123);
    const dir = mkdtempSync(join(tmpdir(), 'thread-stop-'));
    try {
      const aborted = [];
      const dispatcher = createDispatcher({
        channels: { dir, post: async () => {}, threads: {
          list: async channelId => rows.filter(r => r.channelId === channelId),
          get: async (channelId, id) => rows.find(r => r.channelId === channelId && r.threadId === id),
          update: async () => {},
        } },
        bots: {}, host: { abortSessions: ({ sessionId }) => aborted.push(sessionId) },
      });
      await dispatcher.stopThread(stop, { kind: 'human' });
      t.ok('中断先は親と派生の会話だけで、そこから委譲した実行中の件数が確認と一致する',
        aborted.sort().join() === 's-d1-fox,s-d1-owl,s-d2-owl,s-p-owl' && count(aborted) === options.liveChildren());
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { thread: { sessions: { owl: 's-p-owl' }, liveSince: { owl: 123 } },
    derived: rows, services: { background, state: { sessions: [] } } });

  const remoteHostId = 'pcbzzzzzzzzzzzzzzzzc7vwhhi';
  await withChannel(async ({ composers, host }) => {
    const { options, view } = composers[1];
    const requests = [];
    host.invokeOn = async (id, op, args) => {
      requests.push({ id, op, args });
      if (op === 'drafts.save') return { saved: true };
      return { derived: rows, threads: op === 'channels.read' ? [{ threadId: 'P', liveSince: { owl: 222 } }] : rows };
    };
    t.ok('ほかのホストの索引が無い間は件数を出さない', options.liveChildren() === 0);
    let stop;
    host.invoke = async (op, args) => {
      if (op === 'channels.stopThread') stop = args;
      return { stale: true, state: 'idle' };
    };
    const abort = view.el.querySelector('.abort');
    t.ok('実行中は中断できる', !abort.hidden && !abort.disabled);
    abort.click();
    t.ok('確認するまで中断しない', !stop);
    document.querySelector('.abort-confirm button[type="submit"]').click();
    await new Promise(resolve => setImmediate(resolve));
    t.ok('表示先から読み直した開始時刻と派生先を使う', stop?.turns?.owl === 222 && options.liveChildren() === 2
      && requests.filter(r => r.op === 'channels.read').length === 1 && requests.every(r => r.id === remoteHostId));
    t.ok('中断の確認にフォーカスが移ると、同じホストのスレッドに下書きを保存する', requests.length === 2
      && requests.some(r => r.op === 'drafts.save' && r.args.key === 'th:c1:P'));
    t.ok('既に終わった応答を止めたときは通知する', view.el.textContent.includes(ui.interrupt.confirm.ended));
  }, { thread: { sessions: { owl: 's-p-owl' }, state: 'working', liveSince: { owl: 123 } },
    services: { background, viewHostId: () => remoteHostId } });

  // 読み直し（web/channels/stop-read.mjs）。印は開いたときの画面の状態ではなく、そのホストの今のスレッドから
  const calls = [];
  const hostWith = (handlers) => (hostId, op, args) => { calls.push([hostId, op, args]); return handlers[op]?.(args) ?? Promise.reject(new Error(`no ${op}`)); };
  const run = (invokeOn, timeoutMs = 1000) => readRemoteStop({ invokeOn, hostId: remoteHostId, channelId: 'c1', threadId: 'P', timeoutMs });
  const fresh = await run(hostWith({
    'channels.read': async () => ({ posts: [], derived: rows, threads: [{ threadId: 'Q', liveSince: { owl: 1 } }, { threadId: 'P', state: 'working', liveSince: { owl: 222 } }] }),
    'channels.threads': async () => ({ threads: rows, totals: {} }),
  }));
  t.ok('そのホストの今の印と索引を読む（そのホストへ、チャンネルとスレッドを指して）',
    fresh.liveSince.owl === 222 && fresh.index === rows
    && calls.every(([hostId]) => hostId === remoteHostId) && calls.some(([, op, a]) => op === 'channels.read' && a.channelId === 'c1' && a.threadId === 'P')
    && calls.length === 1);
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
  const dig = (o, key) => key.split('.').reduce((v, k) => v?.[k], o) ?? o[key];
  t.ok('知らせの文言が日本語・英語にある', ['interrupt.confirm.stale', 'interrupt.confirm.ended'].every((k) => typeof dig(ui, k) === 'string' && typeof dig(en, k) === 'string' && dig(ui, k) && dig(en, k)));
}
