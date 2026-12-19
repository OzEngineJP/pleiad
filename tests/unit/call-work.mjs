import { createCallBots, splitTaskMarker } from '../../core/bots/call-turn.mjs';
import { i18n } from '../../core/i18n.mjs';

export const name = 'call-work';
export const title = '通話の依頼を通話のスレッドの通常投稿に渡し、同じ投稿の結果だけを区切りで話す';

const LONG = 'Checked dates. '.repeat(20);

export default async function (t) {
  for (const mark of ['[[task]] 題', '[[タスク]] 題', '[[題]]', '[[タスク: 題]]', '[[TASK]] 題',
    '[[Ｔａｓｋ：題]]', '[[ﾀｽｸ]] 題', '[[題]] 別の文', '[[題', '[[task: 題']) {
    const found = splitTaskMarker('Sure. ' + mark + '\r\nOK');
    t.ok(mark + ' を前の文・題・受け付けに分ける', found?.before === 'Sure. ' && found.title === '題' && found.text === 'OK');
  }
  for (const title of ['タスクの状況を確かめる', 'taskbar の不具合を調べる']) {
    t.ok(title + ' の先頭をラベルとして削らない', splitTaskMarker('[[' + title + ']]')?.title === title);
  }
  t.ok('次の行を題にしない', !splitTaskMarker('[[task]]\nTitle\nOK'));
  t.ok('文中の無応答の印は依頼にしない', !splitTaskMarker('Hi [[no-reply]] Title\nOK'));
  t.ok('印が無い・題が空なら依頼にしない', !splitTaskMarker('Hi there') && !splitTaskMarker('Hi [[task]]\n'));
  const incident = '形式検証は、モデルが決まった書き方や印を守れているかを自動で確かめるチェックのことです。今回で言えば、`[[task]]` の印が正しく書かれているかを見るものです。';
  t.ok('バッククォートに続く印は説明として依頼にしない', !splitTaskMarker(incident));
  for (const quoted of ['「[[task]]」って印を付けて、一行で依頼を書いてるよ。', 'たとえば「[[task]] 会議の日程を確認」みたいな形だね。', '『[[task]] 題』と書く。', 'He wrote "[[task]] Title" once.', 'He wrote “[[task]] Title” once.']) {
    t.ok(quoted + ' は説明として依頼にしない', !splitTaskMarker(quoted));
  }
  const mixed = splitTaskMarker('`[[task]]` の印のことです。確認します。[[task]] 会議の日程を確認する\nOK');
  t.ok('説明の後にある本物の印だけを依頼にする', mixed?.before === '`[[task]]` の印のことです。確認します。'
    && mixed.title === '会議の日程を確認する' && mixed.text === 'OK');
  for (const kind of ['channel', 'thread', 'dm', 'failure']) {
    const room = { kind: kind === 'failure' ? 'channel' : kind, channelId: 'ch',
      ...(kind === 'thread' ? { threadId: 'existing' } : {}) };
    // 通話のスレッド: チャンネルの通話は開始の投稿、スレッドの通話はそのスレッド、DM は無し。
    const chat = room.kind === 'channel' ? 'start' : room.kind === 'thread' ? 'existing' : null;
    const ref = { version: 6, channelId: 'ch', room, callId: 'call' };
    const bot = { id: 'owl', name: 'Owl', backend: 'fake', dmChannelId: 'ch' };
    const events = [], rows = [], posts = [], reads = [], botRows = [];
    let speech, summarySignal, memoryReads = 0, fast = false;
    const prompts = [];
    let access = new AbortController();
    const failures = [];
    const background = Promise.withResolvers();
    const source = { kind: 'post', channelId: 'ch', postId: 'existing', quote: 'Friday' };
    const entry = { tier: 'always', text: 'private note', sources: [source] };
    const host = {
      botEnablement: { allowed: () => true },
    };
    const translate = i18n.getFixedT(kind === 'thread' ? 'ja' : 'en');
    const turns = createCallBots({
      log(event, fields) { failures.push({ event, ...fields }); },
      replyRoute: () => ({
        endpoint: { kind: 'openrouter', authorization: async () => '', baseUrl: 'https://example.invalid' },
        fetchImpl: async (_url, options) => {
          const prompt = JSON.parse(options.body).messages[0].content;
          prompts.push(prompt);
          if (prompt.endsWith('Guest arrives')) access.abort();
          let chunks = ['[[ta', 'sk]] Check dates', '\nI will check.'];
          if (prompt.startsWith('Extract')) chunks = [await background.promise];
          if (prompt.startsWith('Summarize')) {
            if (posts.length === 2) return new Response(null, { status: 500 });
            chunks = ['Finished.'];
          }
          if (prompt.endsWith('Send it')) chunks = ['[[task]] Send report to Sam\nOK.'];
          if (prompt.endsWith('Mid')) chunks = ['Sure. Let me look. [', '[Look at logs]]\nOn it.'];
          if (prompt.endsWith('Silent')) chunks = ['Hello. [', '[no-reply]] Title\nOK'];
          if (prompt.endsWith('Quiet')) chunks = ['[[NO_', 'REPLY]]'];
          if (prompt.endsWith('FailMid')) chunks = ['I will look. [[ta', 'sk]] Look at failure\nDo not say this.'];
          if (prompt.endsWith('Another')) chunks = ['[[task]] Check logs\nOK.'];
          if (prompt.endsWith('Fast')) chunks = ['[[task]] Quick one\nOK.'];
          if (prompt.endsWith('Default')) chunks = ['[[task]] Default job'];
          if (prompt.endsWith('Empty')) chunks = ['Hello [[task]]\n'];
          if (prompt.endsWith('ExplainMark')) chunks = ['形式検証は、モデルが決まった書き方や印を守れているかを自動で確かめるチェックのことです。今回で言えば、`', '[[ta', 'sk]]` の印が正しく書かれているかを見るものです。'];
          if (prompt.endsWith('ExplainQuoted')) chunks = ['たとえば「', '[[ta', 'sk]] 会議の日程を確認」みたいな形だね。'];
          if (prompt.endsWith('ExplainThenDelegate')) chunks = ['`[[task]]` の印のことです。確認します。[[task]] 会議の日程を確認する\nOK.'];
          if (prompt.endsWith('Status')) chunks = ['Working on it.'];
          return new Response(chunks.map(content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n').join('') + 'data: [DONE]\n');
        },
      }),
      host, t: translate, now: () => 0,
      bots: { list: async () => [bot], get: async () => bot },
      rooms: { threadAccess: () => access?.signal, onlyPerson: () => true, publishBots() {}, voiceSeat: async () => ({ startedAt: 0, valid: () => true }) },
      memory: { async list({ layer }) {
        memoryReads++;
        if (layer !== bot.id) throw new Error('wrong layer');
        return [entry, { ...entry, tier: 'archive' }, { ...entry, tier: 'workspace', workspace: 'elsewhere' },
          { ...entry, sources: [source, { kind: 'message', quote: 'private' }] },
          { ...entry, sources: [{ ...source, quote: 'removed' }] }];
      } },
      channels: {
        read: async args => {
          reads.push(args);
          if (!chat || args.threadId !== chat) return { posts: [] };
          return { posts: [
            { id: chat, text: kind === 'thread' ? 'Friday' : 'Call started', ...(kind === 'thread' ? {} : { notice: { kind: 'callStarted' } }) },
            { threadId: chat, text: kind === 'thread' ? 'Report due' : 'Chat in call thread' },
            { threadId: 'another', text: 'private' }, { threadId: chat, deletedAt: 1, text: 'removed' },
          ] };
        },
        get: async () => ({ id: 'ch', kind: room.kind === 'dm' ? 'dm' : 'channel', botId: bot.id, members: [bot.id] }),
        async post(args, author) {
          posts.push({ ...args, author });
          if (kind === 'failure') return;
          const n = posts.length;
          host.callTaskQueued({ ...args, id: 'root' + n }, bot.id, 'item' + n);
          events.push('queued');
          if (fast) host.callTaskState(['item' + n], 'done', 'Quick.');
        },
      },
      voice: {
        botReason: async () => null, botReady: () => true, prepareBot: async () => {}, endBots() {},
        onSpeech(fn) { speech = fn; },
        async speakBot({ text, stream, signal, played, started, onStopped }) {
          if (kind === 'failure' && text === translate('channels:call.v2.bot.greeting', { name: bot.name })) {
            throw new DOMException('', 'TimeoutError');
          }
          if (stream) text = (await Array.fromAsync(stream)).join('');
          started();
          played(text);
          events.push(text);
          if (text.endsWith(' Finished.')) {
            summarySignal = signal;
            await new Promise(resolve => signal.addEventListener('abort', () => {
              onStopped();
              resolve();
            }, { once: true }));
          }
        },
      },
      transcript: { task: ({ row, shareWithGuests }) => rows.push({ ...row, shareWithGuests }), botPartial() {}, botFinal({ row }) { botRows.push(row); return true; } },
    });
    const actor = { connId: 'a', workspaceId: null };
    await turns.start(actor, ref, null, chat && room.kind === 'channel' ? chat : null);
    if (kind !== 'dm') await turns.run('call.bot.add', actor, { ...ref, requestId: 'add', botId: bot.id });
    if (kind === 'failure') {
      await new Promise(resolve => setImmediate(resolve));
      const view = turns.live(ref.callId).bots[0];
      t.ok('挨拶の読み上げ失敗は一度だけ記録してエラーを表示する', !events.length && !botRows.length
        && failures.length === 1 && failures[0].event === 'call.reply_failed' && failures[0].kind === 'greeting'
        && failures[0].attempt === 1 && view.status === 'error' && view.reason === 'tts');
    }
    const input = { callId: 'call', row: { id: 'one', at: 0, phase: 'final', text: 'Check dates',
      speaker: { kind: 'person', id: 'user', name: 'A' } } };
    const say = text => turns.onHumanFinal({ ...input, row: { ...input.row, id: text, text } });
    await turns.onHumanFinal(input);
    await turns.onHumanFinal(input);
    const body = translate('channels:call.v2.task.request', { title: 'Check dates', transcript: 'A: Check dates' });
    t.ok(kind + ' 一発言一件で発言者名と文脈を渡す', posts.length === 1 && posts[0].author.uid === 'user'
      && posts[0].text === `@Owl\n\n${body}` && rows.length === 1);
    t.ok(kind + ' 投稿本文に話者と発言が残る', posts[0]?.text.includes('A: Check dates'));
    t.ok(kind + ' 割れた印は読み上げにも出さない', !events.some(e => e.includes('[[') || e.includes('task]]')));
    if (kind === 'failure') {
      t.ok('届かなければ受け付けの声を出さない', rows[0]?.task.status === 'failed'
        && events.at(-1) === translate('channels:call.v2.task.handoffFailed'));
      await say('Again');
      t.ok('渡せなかった依頼は作業の記録に失敗として残る', prompts.at(-1).includes('Task record: failed "Check dates"'));
      const failMid = events.length;
      await say('FailMid');
      t.ok('印の前に文があっても引き渡しに失敗したら失敗の一言を読む',
        events.slice(failMid).join('|') === 'I will look. |' + translate('channels:call.v2.task.handoffFailed')
        && !events.slice(failMid).includes('Do not say this.'));
    } else {
      t.ok(kind + ' 通話のスレッドに渡し、受付の順序', posts[0].threadId === chat
        && rows[0]?.task.target.threadId === chat && rows[0].task.target.postId === 'root1'
        && events.slice(-2).join() === 'queued,I will check.');
      speech('call');
      host.callTaskState(['other'], 'done', 'Unrelated');
      host.callTaskState(['item1'], 'working');
      host.callTaskState(['item1'], 'done', LONG);
      host.callTaskState(['item1'], 'failed');
      await new Promise(setImmediate);
      t.ok(kind + ' 同じ札だけを更新し発話中は待つ', !summarySignal && rows.map(r => r.task.status).join() === 'accepted,working,done'
        && new Set(rows.map(r => r.id)).size === 1);
      if (kind === 'dm') turns.end('call');
      turns.onHumanDrop('call');
      await new Promise(setImmediate);
      t.ok(kind + ' 長い結果は要約し、何の結果かの前置きを付けて話す（終了後は話さない）',
        kind === 'dm' || events.at(-1) ===translate('channels:call.v2.task.resultDone', { title: 'Check dates' }) + ' Finished.');
      speech('call');
      t.ok(kind + ' 物音だけでは要約を捨てない', !summarySignal?.aborted);
      if (kind !== 'thread') {
        await say('Status');
        t.ok(kind + ' 発言が確定したら要約を止める。終了後は話さない', kind === 'dm' ? !summarySignal : summarySignal?.aborted);
      }
    }
    if (kind === 'channel') {
      t.ok('チャンネルの通話も通話のスレッドを読み、親の投稿は読まない', reads[0]?.threadId === chat
        && prompts[0].includes('Chat in call thread') && !prompts[0].includes('Call started'));
      background.resolve('Call chat');
    }
    if (kind === 'thread') {
      t.ok('要点が未完成でも即答でき、同じ場所に残る記憶の引用だけで要点を作る',
        prompts[0].includes('"quotes":["Friday"]') && prompts[0].includes('Report due')
        && !/private|removed/.test(prompts[0]) && !prompts[1].includes('Shared notes'));
      background.resolve('Friday deadline');
      await new Promise(setImmediate);
      await say('Send it');
      t.ok('次の発言が確定したら要約を止める', summarySignal?.aborted);
      t.ok('変更や外部への操作でも追加の確認手順を課さず、依頼を直接渡す',
        !prompts.at(-1).includes('restate the target and content') && !prompts.at(-1).includes('requester explicitly confirms')
        && posts.length === 2 && posts[1].text.includes('Send report to Sam') && posts[1].text.includes('A: Send it'));
      t.ok('参加時の要点を読み直さず毎回使う', memoryReads === 1 && prompts.at(-1).includes('Friday deadline'));
      host.callTaskState(['item2'], 'done', 'Sent. Delivered. Confirmed. ' + 'More details. '.repeat(20));
      await new Promise(setImmediate);
      t.ok('要約の一時的な失敗ではキーの案内を出さず本文の先頭を読む',
        events.at(-1) === translate('channels:call.v2.task.resultDone', { title: 'Send report to Sam' }) + ' Sent. Delivered. Confirmed.'
        && turns.live('call').bots[0].fallback === undefined);

      // 印は文の途中・欠片の境目にあってもよく、前の文はふつうに話す。
      const mark = events.length;
      await say('Mid');
      t.ok('印の前に受け付けを話したら、印の後の受け付けは読まず書き起こしにも残さない',
        posts.length === 3 && events.slice(mark).join('|') === 'Sure. Let me look. |queued'
        && !botRows.some(row => row.text.includes('On it.') || row.text.includes('[[')));
      const silent = events.length;
      await say('Silent');
      t.ok('無応答の印の前だけを話し、作業も受け付けも出さない', posts.length === 3 && events.slice(silent).join('|') === 'Hello. ');
      await say('Empty');
      t.ok('題の無い印は依頼にせず、印を除いて話す', posts.length === 3 && events.at(-1) === 'Hello ');

      // 同じ通話のスレッドで 2 件続けて頼み、走っている作業への追加として一緒に終わる。
      await say('Another');
      t.ok('2 件目の依頼も同じ通話のスレッドに出る', posts.length === 4 && posts[2].threadId === 'existing'
        && posts[3].threadId === 'existing' && !posts.some(p => p.text.includes('Task record')));
      const before = events.length;
      host.callTaskState(['item3', 'item4'], 'working');
      host.callTaskState(['item3', 'item4'], 'done', 'Both finished.');
      host.callTaskState(['item3'], 'done', 'Both finished.');
      await new Promise(setImmediate);
      const statuses = title => rows.filter(r => r.task.title === title).map(r => r.task.status).join();
      t.ok('追加で渡した 2 件を両方追い、同じ結果を一度だけ話す',
        statuses('Look at logs') === 'accepted,working,done' && statuses('Check logs') === 'accepted,working,done'
        && events.slice(before).join('|') === translate('channels:call.v2.task.resultDone', { title: 'Look at logs、Check logs' }) + ' Both finished.');

      await say('Status');
      const last = prompts.at(-1);
      t.ok('作業の記録（依頼した・作業中・終わった）が文脈に入り、事実だけを言う指示がある',
        last.includes('Task record: requested "Send report to Sam"') && last.includes('Task record: working on "Look at logs"')
        && last.includes('Task record: done "Check logs": Both finished.')
        && last.includes('Task record:" are the recorded status') && last.includes('A [[task]] marker requests work and does not establish completion')
        && last.includes('never in both places') && last.includes('Sure. Let me look.') && !last.includes('On it.'));

      // 受け付けの一言より先に結果が出ていたら、受け付けは読まない。
      fast = true;
      const start = events.length, asked = prompts.length;
      await say('Fast');
      await new Promise(setImmediate);
      t.ok('受け付けより先に終わった依頼は受け付けを読まず、結果だけ話す',
        events.slice(start).join('|') === 'queued|' + translate('channels:call.v2.task.resultDone', { title: 'Quick one' }) + ' Quick.'
        && !prompts.slice(asked).some(p => p.startsWith('Summarize')));

      fast = false;
      const plain = events.length;
      await say('Default');
      t.ok('印の前が空で印の後の一言も無ければ、既定の受け付けを読む',
        events.slice(plain).join('|') === 'queued|' + translate('channels:call.v2.task.acceptedSpoken'));

      const explainPosts = posts.length, explainEvents = events.length;
      await say('ExplainMark');
      t.ok('印の説明は欠片が分かれても依頼にせず最後まで読む', posts.length === explainPosts
        && events.slice(explainEvents).join('|') === incident);

      const quotedPosts = posts.length, quotedEvents = events.length;
      await say('ExplainQuoted');
      t.ok('かぎ括弧に続く印も欠片が分かれて届いて依頼にせず最後まで読む', posts.length === quotedPosts
        && events.slice(quotedEvents).join('|') === 'たとえば「[[task]] 会議の日程を確認」みたいな形だね。');

      const mixedPosts = posts.length, mixedEvents = events.length;
      await say('ExplainThenDelegate');
      t.ok('説明の後の本物の印だけを作業に渡す', posts.length === mixedPosts + 1
        && posts.at(-1).text.includes('会議の日程を確認する')
        && events.slice(mixedEvents).join('|') === '`[[task]]` の印のことです。確認します。|queued');
      const count = posts.length;
      await say('Quiet');
      t.ok('無応答の表記違いで依頼しない', posts.length === count && !splitTaskMarker('Hi [[NO_REPLY]]'));
      const prior = events.length;
      await say('Guest arrives');
      t.ok('ゲストが入ったら生成中の返事も止める', events.length === prior);
      access = null;
      host.callTaskState(['item' + count], 'done', 'Private result.');
      t.ok('ゲスト参加前の依頼は完了時も題名を共有しない',
        rows.at(-1).task.status === 'done' && rows.at(-1).shareWithGuests === false);
      await say('Shared Another');
      t.ok('ゲスト同席中の依頼は題名を共有する',
        rows.at(-1).task.title === 'Check logs' && rows.at(-1).shareWithGuests === true);
      await say('Ask Quiet');
      t.ok('同席者にゲストがいればメンバーの質問にもスレッドの内容を使わない',
        !/Friday deadline|Both finished|Quick\./.test(prompts.at(-1)));
      await turns.onHumanFinal({ ...input, guest: true, row: { ...input.row, id: 'guest', text: 'Guest Quiet' } });
      t.ok('ゲスト本人の質問にも非公開の要点や作業結果を使わない',
        prompts.at(-1).endsWith('Guest Quiet') && !/Friday deadline|Both finished|Quick\./.test(prompts.at(-1)));
    }
    turns.end('call');
  }
}
