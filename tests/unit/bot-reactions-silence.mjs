// bot の投稿へのリアクションと、黙って終えたターン。本物のチャンネルのサービスに身代わりの会話・バックエンドをつなぐ。LLM は使わない。
//   リアクション: 問いかけの投稿に 👍 → その bot が起き、包みに reaction="👍"。付けたのが人でも、ほかの bot・Chats の AI でも同じ（付けた者ごとに 1 回）。
//                 答えでないリアクション・同じ者の 2 度目・DM での bot・AI のリアクションは起こさず、次に起きたときに渡す。bot 専用の予算は無い。
//                 外したリアクションは渡さない。自分のリアクションは渡さない。DM の投稿も同じだが、DM では bot のリアクションで起こさない。
//   黙る: 文章なし・[[no-reply]] だけ・「（なし）」のような括弧だけの一言で終えたターンは投稿を残さない。本当の返事は消さない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { open, sleep } from '../lib/ws-client.mjs';
import { startServer } from '../lib/server.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createDispatcher, QUIET_REACTIONS } from '../../core/bots/dispatch.mjs';
import { isSilentReply, stripSilentMark, SILENT_MARK } from '../../core/bots/silence.mjs';
import { answerOf, asksQuestion } from '../../core/bots/reactions.mjs';
import { unrepresentedActivity, vanishedTurnPost } from '../../web/channels/post.mjs';

export const name = 'bot-reactions-silence';
export const title = 'bot の投稿へのリアクション（問いへの答えは人・bot・AI のどれでも起こす（DM の bot・AI は起こさない）・ほかは次に渡す・付け外しと連打）と、黙って終えたターン（印・括弧だけの一言は投稿しない）';

const until = async (fn, { ms = 5000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(20); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 400)}`);
};

export default async function (t) {
  // ================================================================ 部品（純粋）
  {
    const silent = ['', '   ', SILENT_MARK, '[[ NO_REPLY ]]', '（なし）', '(no reply)', '（特になし）', '[no reply]', '…', '...', '。'];
    const spoken = ['なし', 'はい', '「はい」', '(a) と (b) です', '（なし）\n理由は次のとおり', '(see https://example.com)', '(@Owl に任せます)',
      '（返信なしでよいかどうか、もう一度確かめてから決めたいので少し待ってください）', '？', '👍', 'OK', '（なし）ではなく、見つかったのは 3 件です'];
    t.ok('黙ったことを表すだけの文: 空・印・括弧だけの短い一言・省略の記号', silent.every(isSilentReply), JSON.stringify(silent.filter((s) => !isSilentReply(s))));
    t.ok('本当の返事は黙ったことにしない（括弧の外の字・改行・URL・@・長いもの・かぎ括弧・疑問符・絵文字）', spoken.every((s) => !isSilentReply(s)), JSON.stringify(spoken.filter(isSilentReply)));
    t.ok('印は本文から外す（前後の空白も）', stripSilentMark(`了解しました。 ${SILENT_MARK}`) === '了解しました。' && stripSilentMark('a') === 'a');
    t.ok('答えのリアクション: 承諾と断り（肌の色・異体字・性別の印を外して比べる）。ほかは答えではない',
      ['👍', '👍🏽', '✅', '✔️', '👌', '🙆‍♂️', '⭕'].every((e) => answerOf(e) === 'yes') && ['👎', '❌', '🙅‍♀️', '🚫'].every((e) => answerOf(e) === 'no')
      && ['🎉', '😂', '👀', '❤️', ''].every((e) => answerOf(e) === null));
    t.ok('問いかけの投稿: 疑問符か、問いの言い回しで終わる行',
      ['main に入れてよいですか？', 'Shall I merge it?', 'main に入れてよいか', 'このまま進めてもいいですか', '方針を 2 つ考えました。\nどちらにしますか。'].every(asksQuestion)
      && !['マージしました。', 'URL: https://example.com/?a=1', '```\nif (a?.b) run()\n```', '> 入れてよい？\n入れました。', '`a ? b : c` を直しました'].some(asksQuestion));
    const reactionAskYes = [
      '今夜出してよければ、この投稿に 👍 をください。',
      '進めてよければ 👍 を下さい。',
      '問題なければ 👍 で教えてください。',
      'この方針でよければ ✅ をお願いします。',
      'OK なら 👍 を付けて',
      '不要なら 👎 を押して',
      '決めたら 👌 で返して',
      '準備ができたら 👍 でリアクションして',
      'この方針でよければ 👍🏻 をお願いします。',
      '問題なければ ✔️ で知らせて',
      '中止なら 🙅‍♀️ を押して',
      'React with 👍 to proceed.',
      'Please react 👍 to approve.',
      'Give a thumbs up 👍 to merge.',
      'Respond with 👍 or 👎.',
      '進めてよければ 👍 を付けると進めます。',
      '問題なければ 👍 を押せば進めます。',
      'Reply 👍 to confirm.',
      '👍 or 👎 to approve',
    ];
    const reactionAskNo = [
      '✅ テスト通過',
      '✅ テストが通りました。\n❌ 1 件失敗しました。',
      '👍 ありがとうございます。',
      '👍',
      '✅\nお願いします',
      '✅ バグを見つけて直しました。',
      '✅ 繰り返して確認しました。',
      '✅ React build passed.',
      '```\nよければ 👍 をください\n```',
      '`よければ 👍 をください`',
      '> よければ 👍 をください\n了解しました。',
      '🎉 をください',
      // 完了報告: 行頭の絵文字の後に普通の文が続くだけ（絵文字が依頼の目的語ではない）
      '✅ 確認をお願いします',
      '✅ 修正しました。ご確認ください。',
      '✅ 対応完了。レビューをお願いします。',
      '❌ 失敗: 原因を教えてください',
      '⭕ 対応済み。お知らせください',
      '✅ マージ済み。リアクション機能を実装しました。',
      '💯 …リアクションをいただけました',
      '💯 で完了。確認をお願いします',
    ];
    t.ok('問いかけの投稿: 答えの絵文字とリアクション依頼が同じ行にある',
      reactionAskYes.every(asksQuestion), JSON.stringify(reactionAskYes.filter((s) => !asksQuestion(s))));
    t.ok('完了の一覧・絵文字だけ・別行・コードや引用の中のリアクション依頼では起こさない',
      reactionAskNo.every((s) => !asksQuestion(s)), JSON.stringify(reactionAskNo.filter(asksQuestion)));
  }

  // ================================================================ 本物のチャンネルのサービスと身代わりの会話
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-reactions-'));
  const human = { kind: 'human' };
  const BOTS = [
    { id: 'b_owl', name: 'Owl', icon: '🦉', dmChannelId: null, dmSessionId: 's_dm' },
    { id: 'b_lynx', name: 'Lynx', icon: '🐺', dmChannelId: null, dmSessionId: null },
  ];
  const sessions = {};
  const started = [];     // runTurn に渡った { sessionId, prompt }
  const turns = new Map();
  let d = null;
  const channels = createChannelService({
    dir: path.join(tmp, 'channels'), listBots: async () => BOTS,
    hooks: {
      posted: (...a) => d.onPosted(...a), reacted: (...a) => d.onReacted(...a),
      stopThread: (...a) => d.stopThread(...a), botPost: (a) => d.claimPost(a),
    },
  });
  const host = {
    dataDir: tmp,
    store: { get: async (id) => structuredClone(sessions[id] ?? {}), setSessionData: async (id, f, v) => { sessions[id] = { ...sessions[id], [f]: v }; } },
    runtime: { turns }, noticeTarget: async () => null, noticeBlocked: async () => false,
    agentLocaleFor: async () => 'ja', currentLocale: () => 'ja', emitSession: () => {}, abortSessions: async () => {},
    // 本物の runTurn と同じく、始まったら turnExtras を呼ぶ。ターンの中身と終わりはテストが onTurnEvent・onTurnEnd で進める
    runTurn: async (args) => {
      const turn = { info: { sessionId: args.sessionId }, agentLocale: 'ja', usage: {}, stream: {} };
      turns.set(args.sessionId, turn);
      // ターンの記録ができてから数える（先に数えると、記録ができる前にテストが onTurnEnd を呼び、終わりが捨てられて投稿が working のまま残る）
      await d.turnExtras(turn);
      started.push({ sessionId: args.sessionId, prompt: args.prompt, turn });
      return 'ok';
    },
  };
  const bots = {
    get: async ({ botId }) => BOTS.find((b) => b.id === botId) ?? null, list: async () => BOTS,
    createSession: async ({ botId, channel, threadId }) => {
      const sessionId = `s_${botId}_${threadId}`;
      sessions[sessionId] = { bot: { botId, kind: 'thread', channelId: channel.id, threadId, memRev: 0, snapshotDue: false, delivered: [], postCursor: null } };
      return { sessionId };
    },
    ensureDmSession: async () => ({ sessionId: 's_dm' }),
  };
  const memory = { turnContext: async () => ({ notes: [], memRev: 0, delivered: [], snapshotDue: false }) };
  d = createDispatcher({ channels, bots, memory, host });
  await channels.start();
  await d.start();

  /** 走っているターンを、文章 texts を書いて終える（texts は道具を挟んだ別々の文章） */
  const finish = async (run, texts, outcome = 'ok') => {
    for (const text of texts) {
      d.onTurnEvent(run.turn, { type: 'text.delta', text });
      d.onTurnEvent(run.turn, { type: 'text.end' });
    }
    turns.delete(run.sessionId);
    await d.onTurnEnd(run.turn, { outcome });
  };
  const nextStart = (n, label) => until(() => started.length > n && started[n], { label });
  const quietWait = () => sleep(150);
  const turnPosts = async (channelId, threadId) => (await channels.read({ channelId, threadId, limit: 100 })).posts.filter((p) => p.turn && !p.deletedAt);
  // 消した投稿も含めたターンの投稿（保存の記録に「削除された投稿」として残るもの）
  const allTurnPosts = async (channelId, threadId) => (await channels.read({ channelId, threadId, limit: 100 })).posts.filter((p) => p.turn);

  try {
    const channel = await channels.create({ name: 'dev', members: ['b_owl', 'b_lynx'] }, human);
    const root = await channels.post({ channelId: channel.id, text: '@Owl リリースの準備をして' }, human);
    const first = await nextStart(0, 'Owl が @ で起きる');
    await finish(first, ['準備ができました。main に入れてよいですか？']);
    const [question] = await turnPosts(channel.id, root.id);
    t.ok('前提: bot の問いかけがターンの投稿になる', question?.text === '準備ができました。main に入れてよいですか？' && question.state === 'done', JSON.stringify(question));

    // ---- 問いへの人の答え（👍）は bot を起こす
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '👍', on: true }, human);
    const second = await nextStart(1, '👍 で Owl が起きる');
    t.ok('問いかけの投稿に人が 👍 → その bot の同じ会話が起きる', second.sessionId === first.sessionId, second.sessionId);
    t.ok('包みに reaction="👍"・付けた人・投稿の id と書き出しが入る', second.prompt.includes('reaction="👍"') && second.prompt.includes(`post="${question.id}"`)
      && second.prompt.includes('from="あなた"') && second.prompt.includes('main に入れてよいですか？'), second.prompt);

    // ---- 黙って終えた（括弧だけの一言）: 投稿は残らない
    await finish(second, ['（なし）']);
    t.ok('「（なし）」だけで終えたターンは投稿を残さない', (await turnPosts(channel.id, root.id)).length === 1, JSON.stringify(await turnPosts(channel.id, root.id)));
    t.ok('リアクションだけで起きて黙ったターンは、消した投稿（「削除された投稿」）も残さない（見せるものができるまで投稿を作らない）',
      (await allTurnPosts(channel.id, root.id)).length === 1, JSON.stringify(await allTurnPosts(channel.id, root.id)));

    // ---- 同じ人の 2 度目の答え・答えでないリアクション・自分のリアクションは起こさない
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '✅', on: true }, human);
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '🎉', on: true }, human);
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '👀', on: true }, { kind: 'bot', botId: 'b_owl' });
    await quietWait();
    t.ok('同じ投稿への人の 2 度目の答え（✅）・🎉・自分の 👀 では起きない', started.length === 2, JSON.stringify(started.map((s) => s.sessionId)));
    const quiet = (await d.inbox.list({ sessionId: first.sessionId, status: 'pending' })).filter((i) => i.reaction);
    t.ok('起こさないリアクションは次に渡す出来事として待つ（自分のリアクションは積まない）', quiet.length === 2 && quiet.every((i) => i.reaction.quiet)
      && !quiet.some((i) => i.reaction.byKey === 'bot:b_owl'), JSON.stringify(quiet));

    // ---- 外したら取り消す・付け直しても重ねない・連打しても 1 件
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '🎉', on: false }, human);
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '✅', on: false }, human);
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '✅', on: true }, human);
    await quietWait();
    const after = (await d.inbox.list({ sessionId: first.sessionId, status: 'pending' })).filter((i) => i.reaction);
    t.ok('外したリアクションは取り消し、付け直しても 1 件のまま。起きない', started.length === 2 && after.length === 1
      && after[0].reaction.emoji === '✅' && after[0].reaction.quiet, JSON.stringify(after));

    // ---- ほかの bot の 👍 は、人が先に起こした投稿でも起こす（付けた者ごとに 1 回）。待っていた人の ✅ も一緒に渡る
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '👍', on: true }, { kind: 'bot', botId: 'b_lynx' });
    const third = await nextStart(2, 'Lynx の 👍 で Owl が起きる');
    t.ok('問いかけの投稿にほかの bot が 👍 → 人が先に起こした後でも、その bot の同じ会話が起きる', third.sessionId === first.sessionId
      && third.prompt.includes('reaction="👍"') && third.prompt.includes('from="🐺 Lynx (bot)"') && third.prompt.includes('reaction="✅"'), third.prompt);
    await finish(third, ['（なし）']);

    // ---- 同じ bot の 2 度目の答えは起こさない。次に起きたとき（人の @）に、待っていたリアクションがまとめて渡る
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '✅', on: true }, { kind: 'bot', botId: 'b_lynx' });
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '🎉', on: true }, human);
    await channels.react({ channelId: channel.id, postId: question.id, emoji: '🎉', on: false }, human);
    await quietWait();
    t.ok('同じ bot の 2 度目の答え（✅）では起きない', started.length === 3, JSON.stringify(started.map((s) => s.sessionId)));
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl ついでにタグも' }, human);
    const fourth = await nextStart(3, '@ で Owl が起きる');
    t.ok('次に起きたとき、待っていたリアクションが包みで渡る（外した 🎉 は渡らない）', fourth.prompt.includes('reaction="✅"')
      && fourth.prompt.includes('from="🐺 Lynx (bot)"') && !fourth.prompt.includes('🎉') && fourth.prompt.includes('ついでにタグも'), fourth.prompt);
    t.ok('渡したリアクションは待ちから外れる', (await d.inbox.list({ sessionId: first.sessionId, status: 'pending' })).length === 0);

    // ---- 黙る印・本当の返事
    await finish(fourth, ['タグを付けました。', SILENT_MARK]);
    const posts3 = await turnPosts(channel.id, root.id);
    t.ok('文章の後ろの印だけを外し、本当の返事は残す', posts3.length === 2 && posts3.at(-1).text === 'タグを付けました。', JSON.stringify(posts3.at(-1)));
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl 確認だけ' }, human);
    const fifth = await nextStart(4, '@ で Owl が起きる');
    await finish(fifth, [SILENT_MARK]);
    t.ok('印だけで終えたターンは投稿を残さない', (await turnPosts(channel.id, root.id)).length === 2);
    // 人の @ で起きたターンは「…」を先に出す（作業中が見える）。黙って終えたら取り下げ、「削除された投稿」の行を残さない
    t.ok('人の @ で起きて黙ったターンは、消した投稿（「削除された投稿」）も残さない', (await allTurnPosts(channel.id, root.id)).length === 2, JSON.stringify(await allTurnPosts(channel.id, root.id)));
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl 件数は？' }, human);
    const sixth = await nextStart(5, '@ で Owl が起きる');
    await finish(sixth, ['（なし）ではなく、見つかったのは 3 件です']);
    t.ok('括弧で始まっても続きのある返事は消さない', (await turnPosts(channel.id, root.id)).at(-1)?.text === '（なし）ではなく、見つかったのは 3 件です');
    // channels.post で返事を入れた後に「(no reply)」で終えた: 書いた返事だけが残る
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Owl まとめて' }, human);
    const seventh = await nextStart(6, '@ で Owl が起きる');
    await channels.post({ channelId: channel.id, threadId: root.id, text: 'まとめました: 3 件', bySession: seventh.sessionId }, { kind: 'bot', botId: 'b_owl' });
    await finish(seventh, ['(no reply)']);
    t.ok('channels.post で書いた返事の後ろに、黙る一言を足さない', (await turnPosts(channel.id, root.id)).at(-1)?.text === 'まとめました: 3 件', JSON.stringify((await turnPosts(channel.id, root.id)).at(-1)));

    // ---- 問いかけでない投稿への 👍 は起こさない（次に渡す）
    const statement = (await turnPosts(channel.id, root.id)).find((p) => p.text === 'タグを付けました。');
    await channels.react({ channelId: channel.id, postId: statement.id, emoji: '👍', on: true }, human);
    await quietWait();
    t.ok('問いかけでない投稿への 👍 は起こさない（次に渡す）', started.length === 7
      && (await d.inbox.list({ sessionId: first.sessionId, status: 'pending' })).some((i) => i.postId === statement.id && i.reaction?.quiet));

    // ---- 疑問符の無いリアクション依頼の投稿への 👍 で bot が起きる
    const reqRoot = await channels.post({ channelId: channel.id, text: '@Owl 公開の準備ができたら教えて' }, human);
    const reqTurn = await nextStart(started.length, '@ で Owl が起きる（リアクション依頼）');
    await finish(reqTurn, ['準備できました。今夜出してよければ、この投稿に 👍 をください。']);
    const [reqPost] = await turnPosts(channel.id, reqRoot.id);
    const beforeReqReact = started.length;
    await channels.react({ channelId: channel.id, postId: reqPost.id, emoji: '👍', on: true }, human);
    const reqWoke = await nextStart(beforeReqReact, '疑問符なしのリアクション依頼投稿への 👍 で Owl が起きる');
    t.ok('疑問符の無いリアクション依頼の投稿への 👍 で bot が起き、包みに reaction="👍" が入る',
      reqWoke.sessionId === reqTurn.sessionId && reqWoke.prompt.includes('reaction="👍"')
      && reqWoke.prompt.includes(`post="${reqPost.id}"`) && reqWoke.prompt.includes('この投稿に 👍 をください。'), reqWoke.prompt);
    await finish(reqWoke, ['（なし）']);

    // ---- 人の投稿へのリアクションは bot へ渡さない
    await channels.react({ channelId: channel.id, postId: root.id, emoji: '👍', on: true }, human);
    await quietWait();
    t.ok('人の投稿へのリアクションは bot へ渡さない', !(await d.inbox.list({})).some((i) => i.postId === root.id && i.reaction));

    // ---- 止めたスレッドでは起こさない
    const root2 = await channels.post({ channelId: channel.id, text: '@Owl もう一つ' }, human);
    const eighth = await nextStart(started.length, '@ で Owl が起きる');
    await finish(eighth, ['進めてよいですか？']);
    const [q2] = await turnPosts(channel.id, root2.id);
    await channels.stopThread({ channelId: channel.id, threadId: root2.id }, human);
    const stoppedCount = started.length;
    await channels.react({ channelId: channel.id, postId: q2.id, emoji: '👍', on: true }, human);
    await quietWait();
    t.ok('止めたスレッドの問いへの 👍 では起きない', started.length === stoppedCount);

    // ---- 人でない者（bot・Chats の AI）のリアクションも、人と同じに起こす（bot 専用の予算・使用量では止めない）。前の版が保存した budget が残っていても読まない
    const root3 = await channels.post({ channelId: channel.id, text: '@Owl 三つ目' }, human);
    const ninth = await nextStart(started.length, '@ で Owl が起きる');
    await finish(ninth, ['タグを打ってよいですか？']);
    const [q3] = await turnPosts(channel.id, root3.id);
    const systemPosts = async () => (await channels.read({ channelId: channel.id, limit: 100 })).posts.filter((p) => p.author?.kind === 'system').length
      + (await channels.read({ channelId: channel.id, threadId: root3.id, limit: 100 })).posts.filter((p) => p.author?.kind === 'system').length;
    const notices = await systemPosts();
    await channels.react({ channelId: channel.id, postId: q3.id, emoji: '👍', on: true }, { kind: 'bot', botId: 'b_lynx' });
    const tenth = await nextStart(started.length, 'ほかの bot の 👍 で Owl が起きる');
    t.ok('ほかの bot の 👍 でも起きる（予算で止めない。お知らせも出さない）', tenth.sessionId === ninth.sessionId && tenth.prompt.includes('reaction="👍"') && tenth.prompt.includes('from="🐺 Lynx (bot)"')
      && (await systemPosts()) === notices, tenth.prompt);
    await finish(tenth, ['（なし）']);
    await channels.react({ channelId: channel.id, postId: q3.id, emoji: '✅', on: true }, { kind: 'agent', sessionId: 's_chat' });
    const eleventh = await nextStart(started.length, 'Chats の AI の ✅ で Owl が起きる');
    t.ok('Chats の AI の ✅ でも起きる（付けた者ごとに 1 回）', eleventh.sessionId === ninth.sessionId && eleventh.prompt.includes('reaction="✅"'), eleventh.prompt);
    await finish(eleventh, ['（なし）']);
    await channels.react({ channelId: channel.id, postId: q3.id, emoji: '👍', on: true }, human);
    const twelfth = await nextStart(started.length, '人の 👍 で Owl が起きる');
    t.ok('AI の答えが先に起こした投稿でも人の 👍 はまた起こす', twelfth.sessionId === ninth.sessionId
      && twelfth.prompt.includes('reaction="👍"') && twelfth.prompt.includes('from="あなた"'), twelfth.prompt);
    await finish(twelfth, ['（なし）']);

    // ---- 起こさないリアクションは会話ごとに上限まで
    const s1 = first.sessionId;
    for (let i = 0; i < QUIET_REACTIONS + 5; i++) {
      await d.onReacted({ ...statement, reactions: {} }, await channels.get({ channelId: channel.id }), { emoji: '🎉', on: true, by: { kind: 'agent', sessionId: `s_agent_${i}` } });
    }
    t.ok(`起こさずに待たせるリアクションは会話ごとに ${QUIET_REACTIONS} 件まで`, (await d.inbox.list({ sessionId: s1, status: 'pending' })).filter((i) => i.reaction?.quiet).length === QUIET_REACTIONS);

    // ---- DM: bot の問いかけへの 👍 で DM の会話が起きる
    const dm = await channels.createDm({ bot: BOTS[0] });
    BOTS[0].dmChannelId = dm.id;
    sessions.s_dm = { bot: { botId: 'b_owl', kind: 'dm', channelId: dm.id, threadId: null, memRev: 0, snapshotDue: false, delivered: [], postCursor: null } };
    const dmQ = await channels.post({ channelId: dm.id, text: '明日の予定を入れておきましょうか？', turn: { botId: 'b_owl', sessionId: 's_dm' }, state: 'done' }, { kind: 'bot', botId: 'b_owl' });
    // DM では bot・AI の書き込みで起こさないので、ほかの bot の 👍 でも起こさず次に渡す
    const beforeDmReact = started.length;
    await channels.react({ channelId: dm.id, postId: dmQ.id, emoji: '👍', on: true }, { kind: 'bot', botId: 'b_lynx' });
    await quietWait();
    t.ok('DM の bot の問いかけへのほかの bot の 👍 では起きず、次に渡す', started.length === beforeDmReact
      && (await d.inbox.list({ sessionId: 's_dm', status: 'pending' })).some((i) => i.postId === dmQ.id && i.reaction?.byKey === 'bot:b_lynx' && i.reaction.quiet));
    await channels.react({ channelId: dm.id, postId: dmQ.id, emoji: '🙆', on: true }, human);
    const dmRun = await nextStart(beforeDmReact, 'DM の 🙆 で Owl が起きる');
    t.ok('DM の bot の問いかけへの人の 🙆 で DM の会話が起きる（待っていた bot の 👍 も一緒に渡る）', dmRun.sessionId === 's_dm' && dmRun.prompt.includes('reaction="🙆"')
      && dmRun.prompt.includes('reaction="👍"'), dmRun.prompt);
    await finish(dmRun, []);
    const dmPosts = (await channels.read({ channelId: dm.id, limit: 100 })).posts.filter((p) => p.turn && !p.deletedAt);
    t.ok('文章を書かずに終えた DM のターンは投稿を残さない', dmPosts.length === 1 && dmPosts[0].id === dmQ.id, JSON.stringify(dmPosts));
    const dmAll = (await channels.read({ channelId: dm.id, limit: 100 })).posts.filter((p) => p.turn);
    t.ok('文章を書かずに終えた DM のターンは、消した投稿（「削除された投稿」）も残さない', dmAll.length === 1, JSON.stringify(dmAll));

    const activityOf = (page) => unrepresentedActivity(page.threads[0], page.posts);
    async function checkActivity(kind, { routed = false, internal = false, directMessage = false, dmThread = false } = {}) {
      const channelId = directMessage || dmThread ? dm.id : channel.id;
      const root = directMessage ? null : dmThread ? dmQ : await channels.post({ channelId, text: kind }, human);
      const threadId = root?.id ?? null;
      const sessionId = `s_activity_${kind}`;
      const startedAtMs = Date.now() - 2000;
      sessions[sessionId] = { bot: {
        botId: 'b_owl', kind: directMessage ? 'dm' : 'thread', channelId, threadId,
        ...(routed ? { routingCandidate: 'fake:first' } : {}), delivered: [],
      } };
      const read = () => channels.read({ channelId, threadId, channelFeed: true });
      const run = async () => {
        const turn = { info: { sessionId }, startedAtMs, agentLocale: 'ja', usage: {}, stream: {}, userInitiated: !internal };
        turns.set(sessionId, turn);
        await d.turnExtras(turn);
        return { turn, sessionId };
      };
      const first = await run();
      const start = await read();
      const hadPost = start.posts.some(p => p.turn?.sessionId === sessionId);
      const activity = activityOf(start);
      t.ok(`${kind}: the working post or the activity row represents the bot exactly once`,
        internal ? !hadPost && activity[0]?.since === startedAtMs && activity[0].state === 'working' : hadPost && !activity.length);
      d.onTurnEvent(first.turn, { type: 'text.delta', text: 'First visible reply from the bot in this thread.' });
      d.onTurnEvent(first.turn, { type: 'text.end' });
      const writing = await until(async () => {
        const page = await read();
        return page.posts.some(p => p.turn?.sessionId === sessionId && p.text.includes('First visible reply')) && page;
      }, { label: kind });
      t.ok(`${kind}: the first text replaces the activity row with a writing post`,
        !activityOf(writing).length && writing.posts.some(p => p.turn?.sessionId === sessionId && p.state === 'working'));
      await finish(first, []);
      const done = await read();
      t.ok(`${kind}: the finished reply remains and activity clears`, !activityOf(done).length
        && done.posts.some(p => p.turn?.sessionId === sessionId && p.state === 'done'));
      await finish(await run(), [SILENT_MARK]);
      const silent = await read();
      t.ok(`${kind}: an unanswered turn clears activity without adding a reply`,
        !activityOf(silent).length && silent.posts.length === done.posts.length);
    }
    await checkActivity('single candidate');
    await checkActivity('multiple candidates', { routed: true });
    await checkActivity('internal start', { internal: true });
    await checkActivity('multiple candidates internal start', { routed: true, internal: true });
    await checkActivity('DM', { routed: true, directMessage: true });
    await checkActivity('DM thread', { routed: true, dmThread: true });

    // ================================================================ 人に呼ばれていないターンが黙って終えたら、スレッドに何も残さない
    // （消した投稿の「削除された投稿」の行も。2026-11 に #pleiad開発 のスレッドに 7 行並んだ不具合）。
    // 子の完了の知らせ・心拍の引き継ぎ（pulse）・予約した起こし（wake）・使用量の上限でのモデルの切り替えの続き・起動で付け直したターン
    {
      const thRoot = await channels.post({ channelId: channel.id, text: '@Owl 委譲の様子を見ていて' }, human);
      const called = await nextStart(started.length, '@ で Owl が起きる');
      await finish(called, ['子に任せました。終わったら知らせます。']);
      const sid = called.sessionId;
      const count = async () => (await allTurnPosts(channel.id, thRoot.id)).length;
      const base = await count();
      // Pleiad が内部で起こすターン（完了の知らせ・設定の切り替えの続き）は runTurn の hooks.internal。ターンは userInitiated: false
      const internalTurn = async (texts, outcome = 'ok') => {
        const turn = { info: { sessionId: sid }, agentLocale: 'ja', usage: {}, stream: {}, userInitiated: false };
        turns.set(sid, turn);
        await d.turnExtras(turn);
        const early = await count();
        await finish({ turn, sessionId: sid }, texts, outcome);
        return early;
      };
      const earlyNotice = await internalTurn([SILENT_MARK]);
      t.ok('子の完了の知らせで起きて黙ったターンは、始まりにも「…」の投稿を作らない', earlyNotice === base, String(earlyNotice - base));
      t.ok('子の完了の知らせで起きて黙ったターンは、スレッドに何も残さない（消した投稿も）', (await count()) === base, JSON.stringify(await allTurnPosts(channel.id, thRoot.id)));

      await internalTurn([], 'limited');
      t.ok('上限で何も書けずに終えた内部のターンも、スレッドに何も残さない', (await count()) === base, JSON.stringify(await allTurnPosts(channel.id, thRoot.id)));
      await internalTurn([SILENT_MARK]);
      t.ok('モデルを切り替えた続きのターンが黙って終えたら、スレッドに何も残さない', (await count()) === base, JSON.stringify(await allTurnPosts(channel.id, thRoot.id)));

      const n1 = started.length;
      t.ok('前提: 予約した起こしを受ける', (await d.wakeReserved({ botId: 'b_owl', sessionId: sid, channelId: channel.id, threadId: thRoot.id, why: '進み具合', text: '委譲の進み具合を見る' })).ok);
      const woke = await nextStart(n1, '予約した起こしで Owl が起きる');
      const earlyWake = await count();
      await finish(woke, [SILENT_MARK]);
      t.ok('予約した起こし（wake）で起きて黙ったターンは、スレッドに何も残さない（始まりにも作らない）', earlyWake === base && (await count()) === base, JSON.stringify(await allTurnPosts(channel.id, thRoot.id)));

      const n2 = started.length;
      t.ok('前提: 心拍の引き継ぎを受ける', (await d.handoff({ botId: 'b_owl', where: thRoot.id, why: '気になった', text: '子の様子を見る' })).ok);
      const pulsed = await nextStart(n2, '心拍の引き継ぎで Owl が起きる');
      const earlyPulse = await count();
      await finish(pulsed, [SILENT_MARK]);
      t.ok('心拍の引き継ぎ（pulse）で起きて黙ったターンは、スレッドに何も残さない（始まりにも作らない）', earlyPulse === base && (await count()) === base, JSON.stringify(await allTurnPosts(channel.id, thRoot.id)));

      // 起動で付け直したターン（ターンの投稿がまだ無い）が黙って終えた
      const restored = { info: { sessionId: sid }, agentLocale: 'ja', usage: {}, stream: {} };
      turns.set(sid, restored);
      t.ok('前提: 投稿の無いターンを付け直せる', await d.restoreTurn(restored, {}));
      await finish({ turn: restored, sessionId: sid }, [SILENT_MARK]);
      t.ok('起動で付け直した、投稿の無いターンが黙って終えたら、スレッドに何も残さない', (await count()) === base, JSON.stringify(await allTurnPosts(channel.id, thRoot.id)));

      // 言うことがあれば、内部で起きたターンでも返事は残す
      await internalTurn(['子が終わりました。結果は 3 件です。']);
      const spoke = (await turnPosts(channel.id, thRoot.id)).at(-1);
      t.ok('内部で起きたターンでも、書いた返事は投稿に残る', (await count()) === base + 1 && spoke?.text === '子が終わりました。結果は 3 件です。' && spoke.state === 'done', JSON.stringify(spoke));

      // 人が会話の画面から直接書いたターン（userInitiated）は、これまでどおり始まりに「…」を出す
      const typed = { info: { sessionId: sid }, agentLocale: 'ja', usage: {}, stream: {}, userInitiated: true };
      turns.set(sid, typed);
      await d.turnExtras(typed);
      const working = (await turnPosts(channel.id, thRoot.id)).at(-1);
      t.ok('人が書いたターンは、始まりに作業中の投稿（…）を出す', (await count()) === base + 2 && working?.state === 'working', JSON.stringify(working));
      await finish({ turn: typed, sessionId: sid }, ['はい。']);

      // 人が消した投稿は「削除された投稿」のまま（隠すのは bot のターンの、作業中のまま消えた投稿だけ）
      const mine = await channels.post({ channelId: channel.id, threadId: thRoot.id, text: '消す投稿' }, human);
      await channels.remove({ channelId: channel.id, postId: mine.id }, human);
      const gone = (await channels.read({ channelId: channel.id, threadId: thRoot.id, limit: 100 })).posts.find((p) => p.id === mine.id);
      t.ok('人が消した投稿は、画面で隠さない（「削除された投稿」のまま）', Boolean(gone?.deletedAt) && !vanishedTurnPost(gone), JSON.stringify(gone));
      // 前の版が記録に残した、黙って終えたターンの消えた投稿（作業中のまま消したので state が無い）は描かない。記録は書き換えない
      const legacy = { id: 'p_old', threadId: thRoot.id, author: { kind: 'bot', botId: 'b_owl' }, turn: { botId: 'b_owl', sessionId: sid }, text: '', deletedAt: Date.now(), reactions: {} };
      t.ok('記録に残った、中身の無い bot のターンの削除済みの投稿は、画面で描かない', vanishedTurnPost(legacy));
      const doneThenDeleted = { ...spoke, deletedAt: Date.now(), text: '' };
      t.ok('書き終えた bot の投稿を後から消したもの（state が残る）は、隠さない', !vanishedTurnPost(doneThenDeleted));

      // ---- inbox を通らないターン（委譲通知など）でも、pending な quiet リアクションを相乗りで渡す
      const [noticeTargetPost] = await turnPosts(channel.id, thRoot.id);
      await channels.react({ channelId: channel.id, postId: noticeTargetPost.id, emoji: '👍', on: true }, human);
      const quietBefore = await until(async () => {
        const list = (await d.inbox.list({ sessionId: sid, status: 'pending' })).filter((i) => i.postId === noticeTargetPost.id && i.reaction?.quiet);
        return list.length ? list : null;
      }, { label: 'quiet reaction queued' });
      const quietId = quietBefore[0].id;
      const startInternal = async () => {
        const turn = { info: { sessionId: sid }, agentLocale: 'ja', usage: {}, stream: {}, userInitiated: false };
        turns.set(sid, turn);
        const extra = await d.turnExtras(turn);
        return { turn, extra };
      };
      const hasThumb = (notes) => notes.some((n) => n.includes('reaction="👍"') && n.includes(`post="${noticeTargetPost.id}"`) && n.includes('from="あなた"'));

      // 失敗（渡った合図の前）→ delivering から pending に戻る
      const failedInternal = await startInternal();
      t.ok('非 inbox ターンの notes に pending な quiet リアクションの包みが相乗りする',
        hasThumb(failedInternal.extra.notes)
        && (await d.inbox.list({ sessionId: sid, status: 'delivering' })).some((i) => i.id === quietId),
        JSON.stringify(failedInternal.extra.notes));
      turns.delete(sid);
      await d.onTurnEnd(failedInternal.turn, { outcome: 'error' });
      t.ok('相乗りしたターンが渡る前に失敗したら、quiet リアクションは pending に戻る',
        (await d.inbox.list({ sessionId: sid, status: 'pending' })).some((i) => i.id === quietId),
        JSON.stringify(await d.inbox.list({ sessionId: sid })));

      // 中断（渡った合図の前）→ pending に戻る
      const abortedInternal = await startInternal();
      t.ok('再度の非 inbox ターンで、pending に戻った quiet リアクションがもう一度相乗りする', hasThumb(abortedInternal.extra.notes));
      turns.delete(sid);
      await d.onTurnEnd(abortedInternal.turn, { outcome: 'aborted', interrupted: { reason: 'user' } });
      t.ok('相乗りしたターンが渡る前に中断したら、quiet リアクションは pending に戻る',
        (await d.inbox.list({ sessionId: sid, status: 'pending' })).some((i) => i.id === quietId),
        JSON.stringify(await d.inbox.list({ sessionId: sid })));

      // onTurnEnd が来ないまま次のターンが始まった（requeue / abandon）→ abandon で pending に戻り、次のターンへそのまま相乗りする
      const abandonedInternal = await startInternal();
      t.ok('abandon 前提: delivering に入る', (await d.inbox.list({ sessionId: sid, status: 'delivering' })).some((i) => i.id === quietId));
      const recoveredInternal = await startInternal();
      t.ok('前のターンが onTurnEnd 無しで abandon されても、quiet リアクションが pending に戻り次のターンに相乗りする',
        hasThumb(recoveredInternal.extra.notes)
        && (await d.inbox.list({ sessionId: sid, status: 'delivering' })).some((i) => i.id === quietId),
        JSON.stringify(recoveredInternal.extra.notes));

      // 完了 → sent になり、次のターンには二重に渡らない
      await finish({ turn: recoveredInternal.turn, sessionId: sid }, [SILENT_MARK]);
      t.ok('相乗りしたターンが完了したら、quiet リアクションは sent になる',
        (await d.inbox.list({ sessionId: sid, status: 'sent' })).some((i) => i.id === quietId)
        && !(await d.inbox.list({ sessionId: sid, status: 'pending' })).some((i) => i.id === quietId),
        JSON.stringify(await d.inbox.list({ sessionId: sid })));
      const afterSent = await startInternal();
      t.ok('sent になった quiet リアクションは、次の非 inbox ターンには二重に渡らない', !hasThumb(afterSent.extra.notes), JSON.stringify(afterSent.extra.notes));
      await finish({ turn: afterSent.turn, sessionId: sid }, [SILENT_MARK]);

      // delivering 中に外されたリアクションは、ターン失敗で pending に戻った後、次のターンで渡さずに片付く
      await channels.react({ channelId: channel.id, postId: noticeTargetPost.id, emoji: '🎉', on: true }, human);
      await until(async () => (await d.inbox.list({ sessionId: sid, status: 'pending' })).some((i) => i.reaction?.emoji === '🎉'), { label: 'party reaction queued' });
      const partyTurn = await startInternal();
      t.ok('別の quiet リアクション（🎉）も相乗りする', partyTurn.extra.notes.some((n) => n.includes('reaction="🎉"')));
      await channels.react({ channelId: channel.id, postId: noticeTargetPost.id, emoji: '🎉', on: false }, human);
      turns.delete(sid);
      await d.onTurnEnd(partyTurn.turn, { outcome: 'error' });
      const afterUnreact = await startInternal();
      t.ok('外されたリアクションは、次の非 inbox ターンには渡さず inbox から片付く',
        !afterUnreact.extra.notes.some((n) => n.includes('reaction="🎉"'))
        && !(await d.inbox.list({ sessionId: sid, status: 'pending' })).some((i) => i.reaction?.emoji === '🎉'),
        JSON.stringify(afterUnreact.extra.notes));
      await finish({ turn: afterUnreact.turn, sessionId: sid }, [SILENT_MARK]);
    }
  } finally {
    d.stop();
    await channels.close();
  }

  // ================================================================ サーバー越し（bots-host の配線。fake の bot）
  let server = null, c = null;
  try {
    server = await startServer({ env: { PLEIAD_BACKENDS: 'fake' }, dataDir: path.join(tmp, 'data'), timeoutMs: 60_000 });
    c = await open({ port: server.port, token: server.token });
    const call = (op, args) => c.cmd('invoke', { op, args });
    await call('settings.set', { key: 'botEnabled', value: true });
    const owl = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    const dev = await call('channels.create', { name: 'dev' });
    const replies = async (rootId) => (await call('channels.read', { channelId: dev.id, threadId: rootId })).posts.filter((p) => p.turn?.botId === owl.id && !p.deletedAt);
    // 起こした回数（calls）が n に届き、idle に戻るまで待つ（投稿の直後はまだ起きていないことがある）
    const idle = (rootId, calls) => until(async () => { const th = (await call('channels.read', { channelId: dev.id, threadId: rootId })).threads[0]; return th?.state === 'idle' && th.calls >= calls; }, { ms: 20_000, label: 'thread idle' });

    const root = await call('channels.post', { channelId: dev.id, text: '@Owl echo:main に入れてよいですか？' });
    const asked = await until(async () => (await replies(root.id)).find((p) => p.state === 'done'), { ms: 20_000, label: '問いかけの返事' });
    await idle(root.id, 1);
    await call('channels.react', { channelId: dev.id, postId: asked.id, emoji: '👍' });
    // fake は包みの本文をそのまま返す: 2 つ目の返事に、リアクションの説明が入っていれば起きている
    const woke = await until(async () => (await replies(root.id)).find((p) => p.id !== asked.id && p.state === 'done'), { ms: 20_000, label: '👍 で起きた返事' });
    t.ok('サーバー越し: 人が channels.react で問いに 👍 → bot が起き、リアクションが届く', woke.text.includes('👍 が付きました') && woke.text.includes('main に入れてよいですか？'), woke.text);
    await idle(root.id, 2);

    const before = (await replies(root.id)).length;
    await call('channels.post', { channelId: dev.id, threadId: root.id, text: '@Owl echo:（なし）' });
    await idle(root.id, 3);
    t.ok('サーバー越し: 「（なし）」だけで終えたターンは投稿を残さない', (await replies(root.id)).length === before, JSON.stringify(await replies(root.id)));
    await call('channels.post', { channelId: dev.id, threadId: root.id, text: `@Owl echo:${SILENT_MARK}` });
    await idle(root.id, 4);
    t.ok('サーバー越し: 印だけで終えたターンは投稿を残さない', (await replies(root.id)).length === before);
  } finally {
    c?.close?.();
    await server?.stop?.();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
