import { withChannel, withPage } from '../lib/channels-page.mjs';
// チャンネルの流れの部品（web/channels/）の、画面を持たない判定: @ の補完（トークンの取り方・候補の絞り込み）・リアクションの札と手元の先取り・日と時刻の文言・配線。
// 描画・キー操作・出来事での更新は tests/browser/channels.cjs（実ブラウザー）。
import { mentionToken, filterCandidates } from '../../web/ui/channels/mention-model.mjs';
import { pillsOf, withReaction, isMine } from '../../web/ui/channels/reaction-model.mjs';
import { whenText, dayText, unrepresentedActivity, liveBotIds, skipReasonText } from '../../web/channels/post.mjs';
import { lang, setLanguage } from '../../web/i18n.mjs';
import { findMentionBlocks } from '../../web/channels/mention-blocks.mjs';
import { findPost } from '../../web/channels/post-navigation.mjs';
import { hhmm, messageTime } from '../../web/client-format.mjs';

export const name = 'channels-feed-ui';
export const title = 'チャンネルの流れ: @ の補完の判定・候補の絞り込み・リアクションの札・時刻の文言・スレッドを開く口の配線';


export default async function (t) {
  const target = { id: 'older-post' };
  let next = null;
  let current = true;
  const options = {
    current: () => current,
    find: () => next,
    async loadAround() { next = target; },
  };
  t.ok('通知の投稿が最初のページに無ければ、目的の投稿の前後を読む', await findPost(options) === target);
  next = null;
  t.ok('読み込み失敗で同じページを繰り返さない', await findPost({ ...options, loadAround() {} }) === null);
  t.ok('別の画面に移ったら読み込みが完了しても発言へ移らない', await findPost({
    ...options, async loadAround() { next = target; current = false; },
  }) === null);

  // ---- @ のトークン（slash-skills の「/」と同じ判定）
  const tok = (s, caret = s.length) => mentionToken(s, caret);
  t.ok('行頭・空白の後の @ から打った名前を取る', tok('@Ow')?.query === 'Ow' && tok('お願い @Ow')?.query === 'Ow' && tok('a @')?.query === '');
  t.ok('日本語・開き括弧の直後の @ も候補を出す', tok('お願い@Ow')?.query === 'Ow' && tok('（@O')?.query === 'O' && tok('「@')?.query === '');
  t.ok('メールの形・語の途中の @ では出さない', tok('a@Ow') === null && tok('mail@example.com') === null);
  t.ok('@ の後に空白が入ったら終わり。別の @ も新しい始まり', tok('@Ow ') === null && tok('@Owl @Ly')?.query === 'Ly' && tok('@a@b') === null);
  t.ok('カーソルが名前の途中なら続きまで置き換える範囲を返す', (() => { const r = tok('@Owlet', 3); return r?.query === 'Ow' && r.start === 0 && r.end === 6; })());
  t.ok('範囲選択中・長すぎる名前では出さない', mentionToken('@Owl', 4, 2) === null && tok('@' + 'a'.repeat(41)) === null);

  // ---- 候補の絞り込み（前方一致 → 部分一致。元の並びを保つ）
  const cands = [{ id: 'b_owl', name: 'Owl' }, { id: 'b_lynx', name: 'Lynx' }, { id: 'b_kit', name: 'Kit' }, { id: 'b_howl', name: 'Howler' }, { id: 'you', name: 'あなた' }];
  const names = (q) => filterCandidates(cands, q).map((c) => c.name).join(',');
  t.ok('空の問いは全部（元の並び）', names('') === 'Owl,Lynx,Kit,Howler,あなた');
  t.ok('前方一致が先、部分一致が後（大小を区別しない）', names('o') === 'Owl,Howler' && names('OW') === 'Owl,Howler' && names('ow') === 'Owl,Howler');
  t.ok('全角・日本語も当たる。当たらなければ空', names('Ｏｗ') === 'Owl,Howler' && names('あな') === 'あなた' && names('zzz') === '');

  // ---- 入力欄の宛先の塊（本文の `@名前` のうち bot の名前に当たるもの）
  const bots = [{ id: 'b_owl', name: 'Owl' }, { id: 'b_owlet', name: 'Owlet' }, { id: 'b_ru', name: 'ルナ' }];
  const blk = (s, caret = null) => findMentionBlocks(s, bots, { caret }).map((m) => `${m.bot.id}@${m.start}-${m.end}`).join(',');
  t.ok('名前の後に空白・句読点・行末が来たら塊にする。長い名前を先に見る', blk('@Owl お願い') === 'b_owl@0-4' && blk('@Owlet お願い') === 'b_owlet@0-6' && blk('見て@ルナ、どう？') === 'b_ru@2-5');
  t.ok('複数の宛先はそれぞれ塊（全員に届く）', blk('@Owl @ルナ お願い') === 'b_owl@0-4,b_ru@5-8');
  t.ok('打っている途中（キャレットが名前の直後）・名前の続き・メールの形は塊にしない', blk('@Owl', 4) === '' && blk('@Owlx') === '' && blk('a@Owl ') === '' && blk('@Owl_x') === '' && blk('@Owl', null) === 'b_owl@0-4');
  t.ok('bot がいない・名前の無い bot は塊にしない', findMentionBlocks('@Owl ', [], {}).length === 0 && findMentionBlocks('@ ', [{ id: 'x', name: ' ' }], {}).length === 0);
  t.ok('全角・大小の違いは同じ名前として数える（サーバーの解析と同じ）', blk('@ＯＷＬ ') === 'b_owl@0-4' && blk('@owl ') === 'b_owl@0-4');

  // ---- リアクションの札
  const you = { kind: 'human' }, owl = { kind: 'bot', botId: 'b_owl' }, lynx = { kind: 'bot', botId: 'b_lynx' };
  const reactions = { '👍': [owl, you], '🎉': [lynx], '🔥': [] };
  const pills = pillsOf(reactions);
  t.ok('札は付いた順・空の絵文字は出さない', pills.map((p) => p.emoji).join('') === '👍🎉' && pills[0].count === 2 && pills[1].count === 1);
  t.ok('自分の分があれば mine（bot だけなら mine ではない）', pills[0].mine === true && pills[1].mine === false && isMine(you) && !isMine(owl));
  t.ok('reactions が無くても落ちない', pillsOf(undefined).length === 0 && pillsOf({}).length === 0);
  const on = withReaction(reactions, '🎉', true);
  t.ok('付ける: 自分を足す。元の写しは変えない', on['🎉'].length === 2 && on['🎉'].some(isMine) && reactions['🎉'].length === 1);
  t.ok('付けると同じ絵文字をもう一度付けても増えない', withReaction(on, '🎉', true)['🎉'].length === 2);
  const off = withReaction(reactions, '👍', false);
  t.ok('外す: 自分だけを抜く。bot の分は残る', off['👍'].length === 1 && off['👍'][0].botId === 'b_owl');
  t.ok('最後の 1 人が外すと絵文字ごと消える', !('🎉' in withReaction({ '🎉': [you] }, '🎉', false)) && Object.keys(withReaction({}, '🙏', true)).join('') === '🙏');

  // 言語の変更は同じ worker の React 部品にも届くため、画面がある間に切り替えて戻す。
  await withPage(async () => {
    const shown = lang, reasons = [];
    try {
      for (const locale of ['ja', 'en']) {
        await setLanguage(locale);
        reasons.push(['previousRunning', 'botMissing', 'channelArchived', 'channelMissing'].map(skipReasonText));
      }
    } finally {
      await setLanguage(shown);
    }
    t.ok('ルーティンを飛ばした理由は、日英の文で出す。知らない理由の内部名は出さない', reasons[0][0] === '前の実行がまだ終わっていません' && reasons[1][0] === 'The previous run has not finished yet'
      && reasons.flat().every((text) => text.includes(' ') || /[ぁ-ん]/.test(text)) && skipReasonText('unknownReason') === null, JSON.stringify(reasons));
  });

  // ---- 日と時刻の文言（今日は時分だけ、別の日は月日も）
  const now = new Date(2026, 9, 3, 15, 0).getTime();
  const same = new Date(2026, 9, 3, 9, 5).getTime(), yesterday = new Date(2026, 9, 2, 23, 30).getTime(), older = new Date(2026, 8, 20, 8, 0).getTime();
  t.ok('同じ日は時分だけ', /^0?9:05$/.test(whenText(same, now)));
  t.ok('別の日は月日と時分', /9\/20|9月20日/.test(whenText(older, now)) && /8:00/.test(whenText(older, now)));
  t.ok('会話の発言の時刻: 今日は時:分のまま', messageTime(same, now) === hhmm(same) && messageTime(same, now) === '09:05', messageTime(same, now));
  t.ok('会話の発言の時刻: 昨日以前は投稿と同じ月日と時分', messageTime(yesterday, now) === whenText(yesterday, now) && /10\/2|10月2日/.test(messageTime(yesterday, now))
    && messageTime(older, now) === whenText(older, now) && /9\/20|9月20日/.test(messageTime(older, now)), `${messageTime(yesterday, now)} / ${messageTime(older, now)}`);
  t.ok('会話の発言の時刻: 時刻の無い発言は空', messageTime(undefined, now) === '' && messageTime(null, now) === '');
  t.ok('日の区切り: 今日・昨日・それ以前は月日', dayText(same, now) === '今日' && dayText(yesterday, now) === '昨日' && /9月20日/.test(dayText(older, now)));

  // ---- スレッドの要約に出す bot（あなた待ちはターンが終わった後の ToDo の返事待ちでもある）
  const waitingThread = { state: 'idle', sessions: { b_owl: 's_owl', b_lynx: 's_lynx' }, live: {} };
  t.ok('あなた待ちの bot は待っている会話から引く（ThreadState.live が空でも名前が出る）',
    liveBotIds(waitingThread, { waitingIds: new Set(['s_owl']) }, 'waiting').join() === 'b_owl');
  t.ok('会話の集合に無ければ ThreadState.live に戻る',
    liveBotIds({ ...waitingThread, live: { b_lynx: 'waiting' } }, { waitingIds: new Set() }, 'waiting').join() === 'b_lynx');
  t.ok('作業中の bot は走っている会話から引く',
    liveBotIds(waitingThread, { runningIds: new Set(['s_lynx']) }, 'working').join() === 'b_lynx');

  const activity = unrepresentedActivity({ live: { owl: 'waiting', lynx: 'working' }, liveSince: { owl: 1200, lynx: 1400 } }, [
    { turn: { botId: 'owl' }, state: 'done' },
    { turn: { botId: 'lynx' }, state: 'working' },
  ]);
  t.ok('A finished reply leaves room for the next turn, and an active reply represents its own bot',
    activity.length === 1 && activity[0].botId === 'owl' && activity[0].state === 'waiting' && activity[0].since === 1200);

  await withPage(ui => {
    const board = ui.createChannelBoard();
    const card = { threadId: 'chosen', title: 'Daily', cwd: '', marks: [], count: 2, files: 987, at: same };
    board.render({
      groups: [{ id: 'todo', kind: 'status', name: 'Todo', marks: [], cards: [card] }],
      layout: 'board', pending: [], when: whenText,
    }, 'c1');
    const row = board.el.querySelector('[data-thread="chosen"]');
    t.ok('ボードのカードは題を表示し添付の合計は出さない', row?.textContent.includes('Daily') && !/📎|987/.test(row.textContent));
  });

  // ---- 人の宛先の塊（bot の塊と同じ顔＋名前＋×。文書は `@名前` のまま）
  await withPage(async () => {
    const { personBlock, setupMentionBlocks } = await import('../../web/channels/mention-blocks.mjs');
    const { highlightMentions } = await import('../../web/md-decorations.mjs');
    const { mentionPeople } = await import('../../web/channels/post.mjs');
    const person = { uid: 'u_h', name: '花子' };
    globalThis.InputEvent = window.InputEvent; // 共通の差し替えには無い。塊を消した後の input に使われる
    const chip = personBlock(person, '@花子');
    t.ok('人の塊: 顔の 1 字・@・名前・× の順。文書の字は `@名前` のまま（顔の 1 字は字にしない）',
      chip.contentEditable === 'false' && chip.dataset.person === 'u_h' && chip.textContent === '@花子'
      && chip.querySelector('.pc-face')?.dataset.initial === '花' && chip.querySelector('.pc-face')?.textContent === ''
      && chip.querySelector('.mp-at')?.textContent === '@' && chip.querySelector('.mp-nm')?.textContent === '花子'
      && Boolean(chip.querySelector('button.mx')?.getAttribute('aria-label')));
    const withImg = personBlock({ ...person, src: '/p/u_h.png' }, '@花子');
    t.ok('人の塊: 画像があれば顔は <img>（読み込みまでは透明）。「あなた」は faceName の 1 字',
      withImg.querySelector('img.pc-face-img')?.hasAttribute('data-pending') && withImg.textContent === '@花子'
      && personBlock({ uid: 'you', name: 'あなた', faceName: 'Kei' }, '@あなた').querySelector('.pc-face').dataset.initial === 'K');

    const input = document.createElement('div');
    input.contentEditable = 'true';
    document.body.append(input);
    const row = document.createElement('div');
    row.className = 'md-b';
    row.append(personBlock(person, '@花子'), document.createTextNode(' お願い'));
    input.append(row);
    const api = setupMentionBlocks({ input, bots: () => [], people: () => [person] });
    input.querySelector('.mp .mx').click();
    t.ok('人の塊: × で塊ごと消える（後ろの空白 1 つも）', !input.querySelector('.mp') && input.textContent === 'お願い');
    row.replaceChildren(personBlock(person, '@花子'), document.createTextNode(' x'));
    getSelection().setBaseAndExtent(row, 1, row, 1);
    const key = new window.KeyboardEvent('keydown', { key: 'Backspace', cancelable: true });
    t.ok('人の塊: Backspace で塊ごと消える', api.keydown(key) === true && key.defaultPrevented && !input.querySelector('.mp'));
    input.remove();
    delete globalThis.InputEvent;

    // 送った後の投稿の塊
    const root = document.createElement('div');
    root.innerHTML = '<p>@花子 と @あなた と @here と <code>@花子</code></p>';
    highlightMentions(root, ['花子', 'あなた', 'here'], [], [person, { uid: 'you', name: 'あなた' }]);
    const chips = [...root.querySelectorAll('.mention.mtp')];
    t.ok('投稿: 人と「あなた」は塊（顔＋@＋名前）、here は青い字のまま、コードの中は触らない',
      chips.length === 2 && chips[0].dataset.person === 'u_h' && chips[0].textContent === '@花子' && chips[0].querySelector('.pc-face')
      && root.querySelector('.mention:not(.mtp)')?.textContent === '@here' && root.querySelector('code').textContent === '@花子'
      && root.querySelector('code .mtp') === null);
    root.innerHTML = '<p>@花子</p>';
    highlightMentions(root, ['花子'], [{ id: 'b', name: '花子' }], [person]);
    t.ok('投稿: bot と同じ名前なら bot の塊を先にする', Boolean(root.querySelector('.mention[data-bot="b"]')) && !root.querySelector('.mtp'));
    const ctx = { bots: new Map([['b_owl', { name: 'Owl' }]]), person: (uid) => (uid === 'u_h' ? { name: '花子' } : null) };
    const folks = mentionPeople(ctx, ['b_owl', 'person:u_h', 'person:u_x', 'here']);
    t.ok('投稿の人の宛先: bot・名簿に無い人・here は入れず、名簿の人だけを名前つきで返す', folks.length === 1 && folks[0].uid === 'u_h' && folks[0].name === '花子' && folks[0].faceName);
  });

  const opened = [];
  await withChannel(({ feed }) => {
    const post = document.querySelector('#chFeed [data-post-id="chosen"]');
    t.ok('投稿に時刻と反応が出る', post?.querySelector('time')?.dateTime === new Date(same).toISOString()
      && post.querySelector('.reactions')?.textContent.includes('👍'));
    t.ok('人と bot の本文に通常の書式を付け、システム行とは分ける', Boolean(post.querySelector('.post-body.body')
      && document.querySelector('#chFeed [data-post-id="bot"] .post-body.body')
      && document.querySelector('#chFeed .post.sys .post-body:not(.body)')));
    const summary = post.querySelector('.thread-summary');
    t.ok('返信の要約に添付の合計は出さない', summary && !/📎|987/.test(summary.textContent));
    feed.onEvent({ type: 'channelReaction', channelId: 'c1', postId: 'chosen', reactions: {} });
    t.ok('反応の変更は該当する投稿だけに反映する', !document.querySelector('#chFeed [data-post-id="chosen"] .reactions')?.textContent.includes('👍')
      && document.querySelector('#chFeed [data-post-id="P"] .reactions')?.textContent.includes('👍'));
    document.querySelector('#chFeed [data-post-id="chosen"] .thread-summary')?.click();
    t.ok('選んだ投稿を根にして開く', opened.join() === 'c1,chosen');
  }, { summaries: { chosen: { count: 2, files: 987 } }, posts: [
    ...['P', 'chosen'].map(id => ({ id, author: you, text: id, at: same, reactions })),
    { id: 'bot', author: { kind: 'bot', botId: 'owl' }, text: 'reply', at: same },
    { id: 'sys', author: { kind: 'system' }, text: 'notice', at: same },
  ],
    services: { openThread: (...ids) => opened.push(...ids) } });
}
