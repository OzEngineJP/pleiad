// 記録からの組み立て直しの引き継ぎ（core/context-rebuild.mjs）。
//   - 組み立て: 人の発言は全文・索引（ファイル・コマンド・URL・委譲の結果・成果物）・直近のやりとり・履歴の写しの場所が入る
//   - 並び: 発言は記録の順、索引は初出の順（重複は 1 つ）
//   - 上限: 発言が多いときは間を一覧に畳む。索引は先頭のいくつか。包み全体にも上限がある
//   - 委譲の完了通知（taskNotices）は人の発言ではなく「委譲の結果」に数える
import crypto from 'node:crypto';
import { buildRebuildPackage, rebuildEnabled, rebuildTrigger, rebuildReplacesIdleCompaction, REBUILD_FAILURE_BACKOFF_MS, REBUILD_LIMITS } from '../../core/context-rebuild.mjs';

export const name = 'context-rebuild';
export const title = '記録からの組み立て直し: 引き継ぎの組み立て・並び・上限・委譲の結果の見分け';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const user = (text, extra = {}) => ({ role: 'user', text, ...extra });
const assistant = (text, toolCalls = []) => ({ role: 'assistant', text, ...(toolCalls.length ? { toolCalls } : {}) });
const build = (args) => buildRebuildPackage({ ref: '/data/handoff-abc.json', locale: 'ja', ...args });

export default async function (t) {
  t.ok('既定は OFF', rebuildEnabled({}) === false && rebuildEnabled(null) === false);
  t.ok('prefs.contextRebuild が true のときだけ ON', rebuildEnabled({ contextRebuild: true }) === true && rebuildEnabled({ contextRebuild: false }) === false);

  // --- 組み立て: 発言・索引・直近・写しの場所 ---
  const messages = [
    user('最初のお願い https://example.com/spec を見て'),
    assistant('承知しました', [{ name: 'read', input: { file_path: 'D:/dev/app/a.ts' }, result: { text: 'const a = 1;' } }]),
    assistant('', [{ name: 'bash', input: { command: 'npm test' }, result: { text: 'ok' } }]),
    user('ついでに b.ts も直して'),
    assistant('直しました', [{ name: 'edit', input: { file_path: 'D:/dev/app/b.ts' }, result: { text: 'done https://example.com/log' } }]),
    user('ありがとう'),
  ];
  const { context, stats } = build({ messages, presents: [{ name: 'dist/bundle.js' }] });
  t.ok('人の発言が全文・記録の順で入る',
    context.includes('最初のお願い') && context.indexOf('最初のお願い') < context.indexOf('ついでに b.ts も直して')
    && context.indexOf('ついでに b.ts も直して') < context.indexOf('ありがとう'));
  t.ok('写し（handoff-<sha>.json）の場所が入る', context.includes('/data/handoff-abc.json'));
  t.ok('索引にファイル・コマンド・URL・成果物が入る',
    stats.fileCount === 2 && stats.files[0] === 'D:/dev/app/a.ts' && stats.commandCount === 1
    && stats.urls === 2 && stats.presents === 1 && stats.users === 3);
  t.ok('ファイルは初出の順・重複は 1 つ', stats.files[0] === 'D:/dev/app/a.ts' && stats.files[1] === 'D:/dev/app/b.ts');
  t.ok('直近のやりとりは末尾の往復を数える', stats.turns === Math.min(REBUILD_LIMITS.recentTurns, 3));

  // --- 委譲の完了通知は人の発言に数えず「委譲の結果」へ ---
  const notice = '[タスク完了通知]\n件名: 調査\n結果: 完了';
  const withNotice = build({ messages: [user('お願い'), user(notice)], taskNotices: [sha(notice)] });
  t.ok('完了通知は発言に数えない（発言 1 件）', withNotice.stats.users === 1 && withNotice.context.includes('発言（1 件'));
  t.ok('完了通知は委譲の結果として数える', withNotice.stats.reports === 1);

  // --- 上限: 発言が多いときは間を一覧に畳む（先頭と末尾はそのまま）---
  const many = Array.from({ length: REBUILD_LIMITS.userRecent + 30 }, (_, i) => user(`長いお願い ${i} ` + 'x'.repeat(500)));
  const big = build({ messages: many });
  const userPart = big.context.slice(0, big.context.indexOf('## 直近'));
  const lastMiddle = many.length - REBUILD_LIMITS.userRecent - 1;
  t.ok('先頭の発言は全文残る', userPart.includes('長いお願い 0 ' + 'x'.repeat(400)));
  t.ok('間の発言は 1 行の一覧に畳む', userPart.includes(`- 長いお願い ${lastMiddle}`) && !userPart.includes(`長いお願い ${lastMiddle} ` + 'x'.repeat(200)));
  t.ok('末尾の発言は全文残る', userPart.includes(`長いお願い ${many.length - 1} ` + 'x'.repeat(400)));
  t.ok('包み全体の上限を守る', big.context.length <= REBUILD_LIMITS.packageChars);

  // --- 索引の上限: 先頭のいくつかと「ほか N」---
  const manyFiles = Array.from({ length: REBUILD_LIMITS.indexItems + 5 }, (_, i) =>
    assistant('', [{ name: 'read', input: { file_path: `D:/dev/app/f${i}.ts` }, result: { text: 'x' } }]));
  const indexed = build({ messages: [user('全部読んで'), ...manyFiles] });
  t.ok('索引は全部の数を数える', indexed.stats.fileCount === REBUILD_LIMITS.indexItems + 5);
  t.ok('索引の本文は「ほか N」で締める', indexed.context.includes(`ほか 5 件`));

  // --- 空・端の形でも落ちない ---
  const empty = build({ messages: [] });
  t.ok('発言の無い会話でも写しの場所だけは渡る', empty.context.includes('/data/handoff-abc.json') && empty.stats.users === 0);
  const onlyAssistant = build({ messages: [assistant('先に話した')] });
  t.ok('人の発言が無くても直近のやりとりは組めないので発言節は無い', onlyAssistant.stats.turns === 0);

  // --- 内部の行は「あなたの発言」に混ざらない（classifySystemMessages 済みの行を渡す）---
  const internal = build({ messages: [
    user('最初のお願いです'),
    { role: 'user', kind: 'shell', text: '! npm test', command: 'npm test', stdout: 'passed https://example.com/ci', stderr: null },
    { role: 'user', kind: 'command', text: '/review 結果', command: '/review', output: 'ok' },
    { role: 'system', kind: 'compactSummary', text: '', summary: '要約の文' },
    { role: 'system', kind: 'channelEvent', text: '', body: '<pleiad-channel>包み</pleiad-channel>' },
    user('ついでに b.ts も'),
  ] });
  t.ok('内部の行は発言に数えない（発言 2 件）', internal.stats.users === 2 && !internal.context.includes('<pleiad-channel>') && !internal.context.includes('要約の文'));
  t.ok('`!` とスラッシュコマンドはコマンドの索引に載る', internal.stats.commandCount === 2);
  t.ok('シェルの出力の URL も索引に数える', internal.stats.urls === 1);

  // --- bot の会話: 包み（channelEvent）をスレッドの投稿、assistant の文をこれまでの返事として組み立てる ---
  const botRows = [
    { role: 'system', kind: 'channelEvent', body: '<pleiad-channel>最初の投稿</pleiad-channel>', from: 'あなた', history: true },
    assistant('最初の返事'),
    { role: 'system', kind: 'channelEvent', body: '<pleiad-channel>続きの投稿</pleiad-channel>', from: 'あなた' },
    assistant('続きの返事'),
  ];
  const botBuilt = build({ messages: botRows, bot: true });
  t.ok('bot の組み立てにはスレッドの投稿と自分の返事が入る', botBuilt.context.includes('## スレッドの投稿') && botBuilt.context.includes('最初の投稿')
    && botBuilt.context.includes('## これまでの返事') && botBuilt.context.includes('最初の返事') && botBuilt.context.includes('続きの返事'), botBuilt.context);
  t.ok('bot の直近のやりとりは投稿で区切る', botBuilt.stats.posts === 2 && botBuilt.stats.answers === 2 && botBuilt.stats.turns === 2);
  t.ok('bot でも包み全体の上限を守る', botBuilt.context.length <= REBUILD_LIMITS.packageChars);

  // 各ターンの包みに付く前の投稿の写し（history）で同じ投稿が重ならない。黙る印だけの返事は数えない
  const ev = (postId, body, extra = {}) => ({ role: 'system', kind: 'channelEvent', body, from: 'あなた', postId, ...extra });
  const dupRows = [
    ev('p1', '重なる投稿'), assistant('一つ目の返事'),
    ev('p1', '重なる投稿', { history: true }), ev('p2', '二つ目の投稿'), assistant('[[no-reply]]'),
    ev('p1', '重なる投稿', { history: true }), ev('p2', '二つ目の投稿', { history: true }), ev(null, '印なしの投稿'), assistant('  [[no-reply]]  '),
    ev(null, '印なしの投稿', { history: true }), ev('p3', '三つ目の投稿'), assistant('最後の返事'),
  ];
  const dupBuilt = build({ messages: dupRows, bot: true });
  const postsPart = dupBuilt.context.split('\n\n## これまでの返事')[0].split('## スレッドの投稿')[1] ?? '';
  const count = (s, sub) => s.split(sub).length - 1;
  t.ok('同じ投稿の写し（ID が同じ）は 1 回だけ並ぶ', count(postsPart, '重なる投稿') === 1 && count(postsPart, '二つ目の投稿') === 1, postsPart);
  t.ok('ID が取れない行は送り手と本文で見分けて 1 回だけ並ぶ', count(postsPart, '印なしの投稿') === 1 && postsPart.includes('三つ目の投稿'), postsPart);
  t.ok('投稿の件数は重複を除いた数（4 件）', dupBuilt.stats.posts === 4 && postsPart.includes('4 件'), postsPart);
  const answersPart = dupBuilt.context.split('## これまでの返事')[1]?.split('\n\n## ')[0] ?? '';
  t.ok('黙る印だけの返事は「これまでの返事」に入らない', dupBuilt.stats.answers === 2 && !answersPart.includes('no-reply')
    && answersPart.includes('一つ目の返事') && answersPart.includes('最後の返事'), answersPart);
  t.ok('送り手が違えば ID の無い同じ本文も別の投稿', build({ messages: [ev(null, '同文'), ev(null, '同文', { from: '別の人' })], bot: true }).stats.posts === 2);
  t.ok('直近のやりとりは重複を除かず投稿で区切る（既存のまま）', dupBuilt.stats.turns >= 1);

  // --- 区切りの条件: 放置（全会話）・最小サイズ超え（bot だけ）・失敗の後は圧縮に落とす ---
  const now = 1_000_000_000_000;
  const MIN = 150_000;
  t.ok('放置の後で最小サイズ以上なら idle（bot でなくても）', rebuildTrigger({ idle: true, usedTokens: MIN, minTokens: MIN, now }) === 'idle'
    && rebuildTrigger({ bot: true, idle: true, usedTokens: 300_000, minTokens: MIN, now }) === 'idle');
  t.ok('最小サイズ未満なら放置でも区切らない', rebuildTrigger({ bot: true, idle: true, usedTokens: MIN - 1, minTokens: MIN, now }) === null
    && rebuildTrigger({ bot: true, usedTokens: undefined, minTokens: MIN, now }) === null);
  t.ok('bot は放置でなくても最小サイズを超えていれば threshold、bot でなければ区切らない',
    rebuildTrigger({ bot: true, usedTokens: 160_000, minTokens: MIN, now }) === 'threshold'
    && rebuildTrigger({ bot: false, usedTokens: 900_000, minTokens: MIN, now }) === null);
  const failed = [{ phase: 'failed', at: now - 60_000 }];
  t.ok('bot は直前の組み立てが失敗していれば threshold を使わない（放置は使う）。6 時間たてば戻る',
    rebuildTrigger({ bot: true, usedTokens: 160_000, minTokens: MIN, rebuilds: failed, now }) === null
    && rebuildTrigger({ bot: true, idle: true, usedTokens: 160_000, minTokens: MIN, rebuilds: failed, now }) === 'idle'
    && rebuildTrigger({ bot: true, usedTokens: 160_000, minTokens: MIN, rebuilds: failed, now: now + REBUILD_FAILURE_BACKOFF_MS }) === 'threshold'
    && rebuildTrigger({ bot: true, usedTokens: 160_000, minTokens: MIN, rebuilds: [{ phase: 'failed', at: now - 1 }, { phase: 'complete', at: now }], now }) === 'threshold');

  // --- 放置の圧縮を組み立て直しに譲るか（OFF なら圧縮のまま。bot は未対応・失敗の直後なら圧縮に落とす）---
  t.ok('OFF なら bot も bot でなくても放置の圧縮のまま',
    !rebuildReplacesIdleCompaction({ enabled: false, bot: true, now }) && !rebuildReplacesIdleCompaction({ enabled: false, now }));
  t.ok('ON なら bot でない会話は常に譲る', rebuildReplacesIdleCompaction({ enabled: true, supported: false, rebuilds: failed, now }));
  t.ok('ON の bot は、対応していて直前が失敗でなければ譲り、未対応・失敗の直後は譲らず圧縮に落とす',
    rebuildReplacesIdleCompaction({ enabled: true, bot: true, supported: true, now })
    && !rebuildReplacesIdleCompaction({ enabled: true, bot: true, supported: false, now })
    && !rebuildReplacesIdleCompaction({ enabled: true, bot: true, supported: true, rebuilds: failed, now }));

  // --- internalTaskNotice の行は発言ではなく委譲の結果（sha が無くても見分ける）---
  const flagged = build({ messages: [user('お願い'), { role: 'user', internalTaskNotice: true, text: '[タスク完了通知] x' }] });
  t.ok('internalTaskNotice の行は発言に数えない', flagged.stats.users === 1 && flagged.stats.reports === 1);

  // --- Windows のパス（\\ 区切り・ドライブ文字つき）もファイル索引に載る ---
  const win = build({ messages: [user('読んで'),
    assistant('', [{ name: 'read', input: { file_path: 'D:\\dev\\app\\win.ts' }, result: { text: 'x' } }]),
    assistant('', [{ name: 'read', input: { file_path: 'src\\rel\\r.ts' }, result: { text: 'x' } }])] });
  t.ok('バックスラッシュのパスも拾う', win.stats.fileCount === 2 && win.stats.files[0] === 'D:\\dev\\app\\win.ts' && win.stats.files[1] === 'src\\rel\\r.ts');

  // --- 切り詰めの向き: 先頭が巨大でも末尾の発言・直近の往復は残る ---
  const hugeHead = [
    user('最初のお願い ' + 'h'.repeat(20_000)),
    assistant('返答 ' + 'a'.repeat(10_000)),
    user('2 番目のお願い ' + 'i'.repeat(20_000)),
    assistant('返答 2 ' + 'b'.repeat(10_000)),
    user('最後のお願い'),
    assistant('最後の返答'),
  ];
  const squeezed = build({ messages: hugeHead });
  t.ok('末尾の発言は全文残る（切り詰めで消えない）', squeezed.context.includes('最後のお願い'));
  t.ok('直近の往復は新しい方を優先して残る', squeezed.context.includes('最後の返答'));
  const userBlock = squeezed.context.slice(0, squeezed.context.indexOf('## 直近'));
  t.ok('発言の節は枠の中に収まる', userBlock.length <= REBUILD_LIMITS.userChars + 600);
}
