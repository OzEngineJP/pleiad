// 聞こえた投稿が誰との話の続きか。本物のチャンネルのサービスに身代わりの会話をつなぐ。LLM は使わない。
//   引用: @ の無い人の投稿の `>` の引用がスレッドの bot の投稿と一致すれば、その bot が宛先。ほかの bot の聞こえた投稿の包みに to="<その bot>"。
//   引用が無い・当たらない: 今までどおり最後に話した bot が宛先で、その名前を to に付ける。@ があれば @ の相手が受け、引用では宛先を変えない。
//   @ のある投稿の引用が @ の相手でない bot に当たれば、その bot に to 無しの聞こえた投稿が（@ の相手のターンを待たず）すぐ届く。
//   包みに足すのは bot の名前だけで、bot の思考は入らない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sleep } from '../lib/ws-client.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createDispatcher } from '../../core/bots/dispatch.mjs';
import { quoteBlocks, quotedPost, QUOTE_MIN_CHARS } from '../../core/bots/quotes.mjs';

export const name = 'bot-heard-addressee';
export const title = '@ の無い投稿の宛先と聞こえた投稿の手がかり（引用した bot が宛先・無ければ最後に話した bot。宛先の名前を to に付ける。@ が優先。思考は入れない）';

const until = async (fn, { ms = 5000, label = '' } = {}) => {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(20); }
  throw new Error(`timeout: ${label} ${JSON.stringify(last ?? null)?.slice(0, 400)}`);
};

export default async function (t) {
  // ================================================================ 引用の読み方（純粋）
  {
    t.ok('引用のまとまり: `>` の行を印と空白を外してつなぐ。空行で分かれたら別のまとまり。コードの囲みの中は数えない',
      JSON.stringify(quoteBlocks('> 手順は\n> 3 段に分ける\n\nそれで\n>> 入れ子の引用です\n```\n> コードの中\n```')) === JSON.stringify(['手順は3段に分ける', '入れ子の引用です']),
      JSON.stringify(quoteBlocks('> 手順は\n> 3 段に分ける\n\nそれで\n>> 入れ子の引用です\n```\n> コードの中\n```')));
    t.ok(`${QUOTE_MIN_CHARS} 字に満たない引用は手がかりにしない`, quoteBlocks('> はい\n> \nOK').length === 0);
    const posts = [
      { id: 'a', author: { kind: 'bot', botId: 'b_mike' }, text: '**デプロイ**は 3 段に\n分けるのがよいと思います。' },
      { id: 'b', author: { kind: 'bot', botId: 'b_hana' }, text: 'テストは先に流しておきます。' },
      { id: 'c', author: { kind: 'bot', botId: 'b_taro' }, text: 'テストは先に流しておきます。' },
    ];
    t.ok('強調の印・改行・全角半角の違いがあっても、表示された文を写した引用は当たる', quotedPost('> デプロイは 3 段に分けるのがよいと思います。\nそれで', posts)?.id === 'a');
    t.ok('同じ文の投稿が複数なら、いちばん新しいもの', quotedPost('> テストは先に流しておきます\nありがとう', posts)?.id === 'c');
    t.ok('まとまりが複数なら、後ろのまとまりから見る', quotedPost('> デプロイは 3 段に分ける\n前半はよい\n\n> テストは先に流して\nこちらは待って', posts)?.id === 'c');
    t.ok('当たらない・引用が無いなら null', quotedPost('> だれも書いていない文です\nどう？', posts) === null && quotedPost('テストは先に流しておきます。', posts) === null);
  }

  // ================================================================ 本物のチャンネルのサービスと身代わりの会話
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-heard-'));
  const OWNER = 'u_owner';
  const MEMBER = 'u_sato';
  const PEOPLE = [{ uid: OWNER, name: 'オーナー' }, { uid: MEMBER, name: '佐藤' }];
  const human = { kind: 'human' };
  const BOTS = [
    { id: 'b_mike', name: 'Michael', icon: '🦁', dmChannelId: null, dmSessionId: null },
    { id: 'b_hana', name: 'Hanako', icon: '🌸', dmChannelId: null, dmSessionId: null },
    { id: 'b_taro', name: 'Taro', icon: '🐯', dmChannelId: null, dmSessionId: null },
  ];
  const label = (id) => { const b = BOTS.find((x) => x.id === id); return `${b.icon} ${b.name} (bot)`; };
  const sessions = {};
  const started = [];     // runTurn に渡った { sessionId, prompt, turn }
  const turns = new Map();
  let d = null;
  const channels = createChannelService({
    dir: path.join(tmp, 'channels'), ownerUid: () => OWNER, listBots: async () => BOTS, listPeople: async () => PEOPLE,
    hooks: { posted: (...a) => d.onPosted(...a), reacted: (...a) => d.onReacted(...a), stopThread: (...a) => d.stopThread(...a), botPost: (a) => d.claimPost(a) },
  });
  const host = {
    dataDir: tmp,
    store: { get: async (id) => structuredClone(sessions[id] ?? {}), setSessionData: async (id, f, v) => { sessions[id] = { ...sessions[id], [f]: v }; } },
    runtime: { turns }, noticeTarget: async () => null, noticeBlocked: async () => false,
    agentLocaleFor: async () => 'ja', currentLocale: () => 'ja', emitSession: () => {}, abortSessions: async () => {},
    // ターンの記録ができてから数える。ターンの中身と終わりはテストが onTurnEvent・onTurnEnd で進める
    runTurn: async (args) => {
      const turn = { info: { sessionId: args.sessionId }, agentLocale: 'ja', usage: {}, stream: {} };
      turns.set(args.sessionId, turn);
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

  const finish = async (run, texts, { thinking = '' } = {}) => {
    if (thinking) d.onTurnEvent(run.turn, { type: 'thinking.delta', text: thinking });
    for (const text of texts) {
      d.onTurnEvent(run.turn, { type: 'text.delta', text });
      d.onTurnEvent(run.turn, { type: 'text.end' });
    }
    turns.delete(run.sessionId);
    await d.onTurnEnd(run.turn, { outcome: 'ok' });
  };
  const runOf = (botId, after, what) => until(() => started.slice(after).find((s) => s.sessionId.startsWith(`s_${botId}_`)), { label: `${what}: ${botId}` });
  const toAttr = (prompt) => /<pleiad-channel [^>]*heard="true"[^>]*>/.exec(prompt)?.[0].match(/ to="([^"]*)"/)?.[1] ?? null;

  try {
    const channel = await channels.create({ name: 'dev', members: BOTS.map((b) => b.id) }, human);
    // 起きる順（= ターンの投稿の並び）は @ の順。最後に話したのは Hanako になる
    const root = await channels.post({ channelId: channel.id, text: '@Michael @Taro @Hanako リリースの段取りを決めたい' }, human);
    await until(() => started.length >= 3, { label: '3 体が @ で起きる' });
    const said = { b_mike: 'デプロイは 3 段に分けるのがよいと思います。', b_taro: '了解です。', b_hana: 'テストは先に流しておきます。' };
    for (const id of ['b_mike', 'b_taro', 'b_hana']) await finish(await runOf(id, 0, '最初のターン'), [said[id]], { thinking: `${id} のひみつの考え` });
    const thread = (await channels.read({ channelId: channel.id, threadId: root.id, limit: 100 })).posts.filter((p) => p.turn && !p.deletedAt);
    t.ok('前提: 3 体の返事が並び、最後に話したのは Hanako', thread.length === 3 && thread.at(-1).author.botId === 'b_hana', JSON.stringify(thread.map((p) => [p.author.botId, p.text])));

    // ---- 最後に話したのは Hanako だが、Michael の投稿を引用した: Michael が宛先、Hanako・Taro は to="Michael" の聞こえた投稿で受ける
    let mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: `> ${said.b_mike}\nそれでお願いします` }, human);
    const mike1 = await runOf('b_mike', mark, '宛先の Michael');
    t.ok('引用した投稿の bot（Michael）が宛先になり、自分あてで受ける（heard も to も付かない）', !mike1.prompt.includes('heard="true"') && !mike1.prompt.includes(' to="')
      && mike1.prompt.includes('それでお願いします'), mike1.prompt);
    await finish(mike1, []);
    const hana1 = await runOf('b_hana', mark, '聞こえた Hanako'), taro1 = await runOf('b_taro', mark, '聞こえた Taro');
    t.ok('最後に話した Hanako は宛先にならず、to="🦁 Michael (bot)" の聞こえた投稿として受ける（Taro も同じ）', toAttr(hana1.prompt) === label('b_mike') && toAttr(taro1.prompt) === label('b_mike'),
      `${hana1.prompt}\n----\n${taro1.prompt}`);
    t.ok('包みに bot の思考は入らない', ![mike1, hana1, taro1].some((r) => r.prompt.includes('ひみつの考え')));
    await finish(hana1, []);
    await finish(taro1, []);

    // ---- 引用が無い: 最後に話した Hanako が宛先で、ほかの bot の to に Hanako が付く
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '次はどうしますか' }, human);
    const hana2 = await runOf('b_hana', mark, '宛先の Hanako');
    t.ok('引用が無ければ、今までどおり最後に話した bot（Hanako）が宛先', !hana2.prompt.includes('heard="true"'), hana2.prompt);
    await finish(hana2, []);
    const mike2 = await runOf('b_mike', mark, '聞こえた Michael'), taro2 = await runOf('b_taro', mark, '聞こえた Taro');
    t.ok('引用が無ければ、直前に話していた Hanako の名前が聞こえた投稿の to に付く（Michael・Taro とも）', toAttr(mike2.prompt) === label('b_hana') && toAttr(taro2.prompt) === label('b_hana'),
      `${mike2.prompt}\n----\n${taro2.prompt}`);
    await finish(mike2, []);
    await finish(taro2, []);

    // ---- 引用がどの bot の投稿にも当たらない: 最後に話した Hanako に戻る
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '> だれも書いていない文を引用します\nこれはどう？' }, human);
    const hana3 = await runOf('b_hana', mark, '宛先の Hanako');
    t.ok('引用がどの bot の投稿にも当たらなければ、最後に話した bot が宛先', !hana3.prompt.includes('heard="true"'), hana3.prompt);
    await finish(hana3, []);
    const mike3 = await runOf('b_mike', mark, '聞こえた Michael');
    t.ok('そのとき聞こえた投稿の to は最後に話した bot', toAttr(mike3.prompt) === label('b_hana'), mike3.prompt);
    await finish(mike3, []);
    await finish(await runOf('b_taro', mark, '聞こえた Taro'), []);

    // ---- @ のある投稿が別の bot（Michael）を引用: @ の相手（Taro）が宛先のまま。引用元の Michael には、Taro のターンを待たず、to 無しの聞こえた投稿ですぐ届く。Hanako には届かない
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: `> ${said.b_mike}\n@Taro これで進めてよいですか` }, human);
    const taro4 = await runOf('b_taro', mark, '@ の Taro');
    t.ok('@ の相手（Taro）は今までどおり直接の宛先で、自分あてで受ける（heard は付かない）', !taro4.prompt.includes('heard="true"') && taro4.prompt.includes('これで進めてよいですか'), taro4.prompt);
    // Taro のターンは終えないまま（長い作業中）、Michael に届く
    const mike4 = await runOf('b_mike', mark, '引用元の Michael');
    t.ok('引用元の Michael に、Taro のターンの終わりを待たず、聞こえた投稿としてすぐ届く', /<pleiad-channel [^>]*heard="true"/.test(mike4.prompt) && mike4.prompt.includes('これで進めてよいですか'), mike4.prompt);
    t.ok('その聞こえた投稿には、@ の相手を to として付けない', toAttr(mike4.prompt) === null && !/<pleiad-channel [^>]* to="/.test(mike4.prompt), mike4.prompt);
    await finish(taro4, []);
    await finish(mike4, []);
    await sleep(200);
    t.ok('引用していない bot（Hanako）には何も届かない', started.slice(mark).every((r) => r.sessionId === taro4.sessionId || r.sessionId === mike4.sessionId), JSON.stringify(started.slice(mark).map((r) => r.sessionId)));

    // ---- @ の相手と同じ bot を引用: 聞こえた投稿は作らない（@ の相手だけが受ける）
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: `> ${said.b_taro}\n@Taro 続けてください` }, human);
    const taro5 = await runOf('b_taro', mark, '@ の Taro');
    await finish(taro5, []);
    await sleep(200);
    t.ok('引用元が @ の相手と同じなら、聞こえた投稿は作らない（Taro だけが受ける）', !taro5.prompt.includes('heard="true"') && started.slice(mark).every((r) => r.sessionId === taro5.sessionId), JSON.stringify(started.slice(mark).map((r) => r.sessionId)));

    // ---- @ のある投稿に引用が無い: 今までどおり @ の相手だけが受ける
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Taro 引用なしでお願いします' }, human);
    const taro6 = await runOf('b_taro', mark, '@ の Taro');
    await finish(taro6, []);
    await sleep(200);
    t.ok('@ があって引用が無ければ、今までどおり @ の相手（Taro）だけが受ける（聞こえた投稿も届かない）', !taro6.prompt.includes('heard="true"') && started.slice(mark).every((r) => r.sessionId === taro6.sessionId), JSON.stringify(started.slice(mark).map((r) => r.sessionId)));

    // ---- @ のある投稿の引用がどの bot にも当たらない: 今までどおり
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '> だれも書いていない別の文です\n@Taro これはどうですか' }, human);
    const taro7 = await runOf('b_taro', mark, '@ の Taro');
    await finish(taro7, []);
    await sleep(200);
    t.ok('@ があって引用が当たらなければ、@ の相手だけが受ける（ほかの bot には届けない）', started.slice(mark).every((r) => r.sessionId === taro7.sessionId), JSON.stringify(started.slice(mark).map((r) => r.sessionId)));

    // ---- 人の投稿の引用（`>`・answerTo）では誰にも余計に届かない
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '> リリースの段取りを決めたい\n@Taro 進捗どうですか' }, human);
    const taro8 = await runOf('b_taro', mark, '@ の Taro');
    await finish(taro8, []);
    await sleep(200);
    t.ok('人の投稿を `>` で引用しても、@ の相手以外の bot には余計に届かない', !taro8.prompt.includes('heard="true"') && started.slice(mark).every((r) => r.sessionId === taro8.sessionId), JSON.stringify(started.slice(mark).map((r) => r.sessionId)));

    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Taro こちらも見てください', answerTo: root.id }, human);
    const taro8b = await runOf('b_taro', mark, '@ の Taro');
    await finish(taro8b, []);
    await sleep(200);
    t.ok('人の投稿への返信（answerTo）で @ しても、@ の相手以外の bot には届かない', !taro8b.prompt.includes('heard="true"') && started.slice(mark).every((r) => r.sessionId === taro8b.sessionId), JSON.stringify(started.slice(mark).map((r) => r.sessionId)));

    // ---- bot の投稿への返信（answerTo）で別の bot を @: 返信先の bot にも聞こえた投稿としてすぐ届く
    const mikePost = thread.find((p) => p.author.botId === 'b_mike');
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Taro 返信先の件も合わせて確認してください', answerTo: mikePost.id }, human);
    const taro9 = await runOf('b_taro', mark, '@ の Taro');
    const mike9 = await runOf('b_mike', mark, '返信先の Michael');
    t.ok('bot の投稿への返信（answerTo）で別の bot を @ したときも、返信先の bot に to 無しの聞こえた投稿ですぐ届く',
      /<pleiad-channel [^>]*heard="true"/.test(mike9.prompt) && toAttr(mike9.prompt) === null && !/<pleiad-channel [^>]* to="/.test(mike9.prompt), mike9.prompt);
    await finish(taro9, []);
    await finish(mike9, []);
    await sleep(200);
    t.ok('answerTo の返信先以外の bot（Hanako）には届かない', started.slice(mark).every((r) => r.sessionId === taro9.sessionId || r.sessionId === mike9.sessionId), JSON.stringify(started.slice(mark).map((r) => r.sessionId)));

    // ---- 別スレッドの投稿の引用は届かない
    mark = started.length;
    const otherRoot = await channels.post({ channelId: channel.id, text: '@Michael 別スレッドの相談です' }, human);
    const otherMike = await until(() => started.slice(mark).find((s) => s.sessionId === `s_b_mike_${otherRoot.id}`), { label: '別スレッドの Michael' });
    const otherSaid = '別スレッドだけの特別な方針メモです。';
    await finish(otherMike, [otherSaid]);
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: `> ${otherSaid}\n@Taro 別スレッドの文を引きました` }, human);
    const taro10 = await runOf('b_taro', mark, '@ の Taro');
    await finish(taro10, []);
    await sleep(200);
    t.ok('別スレッドの bot の投稿を引用しても、その bot には届かない', started.slice(mark).every((r) => r.sessionId === taro10.sessionId), JSON.stringify(started.slice(mark).map((r) => r.sessionId)));

    // ---- 引用元の bot がターン中でも 1 回だけ届く
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@Michael 長い作業を始めてください' }, human);
    const mikeBusy = await runOf('b_mike', mark, '作業中の Michael');
    const mark2 = started.length;
    const busyQuoted = await channels.post({ channelId: channel.id, threadId: root.id, text: `> ${said.b_mike}\n@Taro こちらもお願いします` }, human);
    const taro11 = await runOf('b_taro', mark2, '@ の Taro');
    await finish(taro11, []);   // Michael のターン中に Taro のターンが先に終わっても、二重に届かない
    await finish(mikeBusy, ['作業が終わりました。']);
    const mikeAfter = await runOf('b_mike', mark2, 'ターン後の Michael');
    await finish(mikeAfter, []);
    await sleep(200);
    const mikeRuns = started.slice(mark2).filter((r) => r.sessionId === mikeBusy.sessionId);
    const mikeItems = (await d.inbox.list({})).filter((i) => i.postId === busyQuoted.id && i.botId === 'b_mike');
    t.ok('引用元の bot がターン中でも、聞こえた投稿は 1 回だけ届く（to なし）',
      mikeRuns.length === 1 && mikeItems.length === 1 && /<pleiad-channel [^>]*heard="true"/.test(mikeAfter.prompt)
        && mikeAfter.prompt.includes('こちらもお願いします') && toAttr(mikeAfter.prompt) === null
        && started.slice(mark2).every((r) => r.sessionId === taro11.sessionId || r.sessionId === mikeBusy.sessionId),
      JSON.stringify({ runs: mikeRuns.length, items: mikeItems.length, sessions: started.slice(mark2).map((r) => r.sessionId) }));

    // ---- 人だけを @ した投稿・何も @ しない投稿・人と bot の両方を @ した投稿
    await channels.update({ channelId: channel.id, people: [{ uid: MEMBER, addedBy: OWNER, addedAt: 1 }] }, human);

    // 1. 人だけを @ した投稿: どの bot も宛先にせず、スレッドの bot 全員に to 無しの聞こえた投稿としてすぐ届く（ターンの投稿も作らない）
    const turnPostsBefore = (await channels.read({ channelId: channel.id, threadId: root.id, limit: 100 })).posts.filter((p) => p.turn && !p.deletedAt).length;
    mark = started.length;
    const personOnlyPost = await channels.post({ channelId: channel.id, threadId: root.id, text: '@佐藤 この件どう思いますか' }, human);
    const mikeP = await runOf('b_mike', mark, '人だけ @ の Michael');
    const taroP = await runOf('b_taro', mark, '人だけ @ の Taro');
    const hanaP = await runOf('b_hana', mark, '人だけ @ の Hanako');
    const turnPostsDuring = (await channels.read({ channelId: channel.id, threadId: root.id, limit: 100 })).posts.filter((p) => p.turn && !p.deletedAt).length;
    t.ok('人だけを @ した投稿: どの bot も宛先にせず（ターンの投稿を作らず）、スレッドの bot 全員に heard="true"・to なしですぐ届く',
      personOnlyPost.mentions?.includes(`person:${MEMBER}`)
      && turnPostsDuring === turnPostsBefore
      && [mikeP, taroP, hanaP].every((r) => /<pleiad-channel [^>]*heard="true"/.test(r.prompt) && toAttr(r.prompt) === null && !/<pleiad-channel [^>]* to="/.test(r.prompt) && r.prompt.includes('この件どう思いますか')),
      JSON.stringify({ mentions: personOnlyPost.mentions, turnPostsBefore, turnPostsDuring, prompts: [mikeP.prompt, taroP.prompt, hanaP.prompt] }));
    await finish(mikeP, []);
    await finish(taroP, []);
    await finish(hanaP, []);

    // 人だけを @ した投稿（bot の投稿を引用していても、どの bot も宛先にしない）
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: `> ${said.b_mike}\n@あなた こちら確認お願いします` }, { kind: 'human', uid: MEMBER });
    const mikeYou = await runOf('b_mike', mark, '@あなた の Michael');
    const taroYou = await runOf('b_taro', mark, '@あなた の Taro');
    const hanaYou = await runOf('b_hana', mark, '@あなた の Hanako');
    t.ok('オーナーへの @ だけ（bot 引用あり）でも、どの bot も宛先にせず全員に heard="true"・to なしですぐ届く',
      [mikeYou, taroYou, hanaYou].every((r) => /<pleiad-channel [^>]*heard="true"/.test(r.prompt) && toAttr(r.prompt) === null && !/<pleiad-channel [^>]* to="/.test(r.prompt)),
      JSON.stringify([mikeYou.prompt, taroYou.prompt, hanaYou.prompt]));
    await finish(mikeYou, []);
    await finish(taroYou, []);
    await finish(hanaYou, []);

    // 2. 何も @ しない人の投稿（退行）: 今までどおり最後に話した bot（Michael。直前で作業完了した順）が宛先
    const lastSpokeId = (await channels.read({ channelId: channel.id, threadId: root.id, limit: 100 })).posts.findLast((p) => !p.deletedAt && p.author?.kind === 'bot' && p.author.botId)?.author.botId;
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '何も @ しない続きの投稿です' }, human);
    const plainTarget = await runOf(lastSpokeId, mark, '何も @ しない宛先');
    t.ok('何も @ しない人の投稿（退行）: 今までどおり最後に話した bot が宛先になる', !plainTarget.prompt.includes('heard="true"') && plainTarget.prompt.includes('何も @ しない続きの投稿です'), plainTarget.prompt);
    await finish(plainTarget, []);
    for (const id of ['b_mike', 'b_taro', 'b_hana'].filter((x) => x !== lastSpokeId)) {
      const other = await runOf(id, mark, `何も @ しない聞こえた ${id}`);
      t.ok(`何も @ しない人の投稿: ${id} は to="${label(lastSpokeId)}" で聞こえた投稿を受ける`, toAttr(other.prompt) === label(lastSpokeId), other.prompt);
      await finish(other, []);
    }

    // 3. 人と bot の両方を @ した投稿（退行）: bot の @ の相手（Taro）が宛先になり、ほかの bot には届かない
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, text: '@佐藤 @Taro 両方を呼んで確認します' }, human);
    const taroBoth = await runOf('b_taro', mark, '人と bot 両方 @ の Taro');
    await finish(taroBoth, []);
    await sleep(200);
    t.ok('人と bot の両方を @ した投稿（退行）: bot の @ の相手（Taro）だけが宛先で受ける',
      !taroBoth.prompt.includes('heard="true"') && taroBoth.prompt.includes('両方を呼んで確認します')
      && started.slice(mark).every((r) => r.sessionId === taroBoth.sessionId),
      JSON.stringify({ prompt: taroBoth.prompt, sessions: started.slice(mark).map((r) => r.sessionId) }));

    // 4. to（画面で宛先を選んだ）があり、人だけを @ した投稿（退行）: to の bot が宛先のまま
    mark = started.length;
    await channels.post({ channelId: channel.id, threadId: root.id, to: 'b_mike', text: '@佐藤 宛先チップで選んだ共有です' }, human);
    const mikeChosen = await runOf('b_mike', mark, 'to 指定の Michael');
    t.ok('人の投稿で to があるときは、人だけを @ していても to の bot（Michael）が宛先になる',
      !mikeChosen.prompt.includes('heard="true"') && mikeChosen.prompt.includes('宛先チップで選んだ共有です'), mikeChosen.prompt);
    await finish(mikeChosen, []);
    for (const id of ['b_taro', 'b_hana']) {
      const other = await runOf(id, mark, `to 指定の聞こえた ${id}`);
      t.ok(`to 指定の聞こえた投稿: ${id} には to="${label('b_mike')}" が付く`, toAttr(other.prompt) === label('b_mike'), other.prompt);
      await finish(other, []);
    }

    const items = await d.inbox.list({});
    t.ok('出来事の heardTo は聞こえた投稿にだけ残り、受け取る bot 自身の id は残さない', items.filter((i) => i.heardTo).every((i) => i.heard && i.heardTo !== i.botId)
      && items.some((i) => i.botId === 'b_hana' && i.heardTo === 'b_mike') && !items.some((i) => !i.heard && i.heardTo), JSON.stringify(items.map((i) => [i.botId, i.heard ?? false, i.heardTo ?? null])));
  } finally {
    d.stop();
    await channels.close();
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}
