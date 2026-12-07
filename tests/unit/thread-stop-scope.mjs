// スレッドの「中断」の確かめが数える「一緒に止まる動いている子」の範囲（web/channels/stop-scope.mjs）。
// 止める側（core/bots/dispatch.mjs の derivedThreads）と同じ範囲 = このスレッドの bot の会話 + 派生のスレッド（origin で辿れる。孫も）の bot の会話。
// 派生のスレッドの bot が委譲した子が走っているのに、確かめに「動いている子」の行が出ない（数えない）ことが無いように。
import { readFileSync } from 'node:fs';
import { derivedThreadRows, derivedSessionIds } from '../../web/channels/stop-scope.mjs';
import { liveDelegatedCount, workItems } from '../../web/background-model.mjs';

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
    && /const stopScope = \{[\s\S]*?derivedSessionIds\(host\.state\?\.threadIndex\?\.threads \?\? \[\], S\.channelId, S\.threadId\)[\s\S]*?\}/.test(thread)
    && /liveChildren: \(\) => liveDelegatedCount\([^)]*host\.background\.items\(stopScope\)/.test(thread)
    && !/liveChildren: \(\) => liveDelegatedCount\([^)]*host\.background\.items\(scope\)/.test(thread));
}
