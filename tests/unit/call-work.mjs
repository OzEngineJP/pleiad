import { createCallBots, splitTaskMarker } from '../../core/bots/call-turn.mjs';
import { i18n } from '../../core/i18n.mjs';

export const name = 'call-work';
export const title = '通話の依頼を通常投稿に渡し、同じ投稿の結果だけを区切りで話す';

export default async function (t) {
  t.ok('先頭行だけを印として取り除く', !splitTaskMarker('Hi\n[[task]] Title') &&
    splitTaskMarker('[[task]] Title\r\nOK').text === 'OK');
  for (const kind of ['channel', 'thread', 'dm', 'failure']) {
    const room = { kind: kind === 'failure' ? 'channel' : kind, channelId: 'ch',
      ...(kind === 'thread' ? { threadId: 'existing' } : {}) };
    const ref = { version: 5, channelId: 'ch', room, callId: 'call' };
    const bot = { id: 'owl', name: 'Owl', backend: 'fake', dmChannelId: 'ch' };
    const events = [], rows = [], posts = [];
    let speech, summarySignal, reads = 0;
    const prompts = [];
    const background = Promise.withResolvers();
    const source = { kind: 'post', channelId: 'ch', postId: 'existing', quote: 'Friday' };
    const entry = { tier: 'always', text: 'private note', sources: [source] };
    const host = {
      botEnablement: { allowed: () => true },
    };
    const translate = i18n.getFixedT(kind === 'thread' ? 'ja' : 'en');
    const turns = createCallBots({
      replyRoute: () => ({
        endpoint: { kind: 'openrouter', authorization: async () => '', baseUrl: 'https://example.invalid' },
        fetchImpl: async (_url, options) => {
          const prompt = JSON.parse(options.body).messages[0].content;
          prompts.push(prompt);
          let chunks = ['[[ta', 'sk]] Check dates', '\nI will check.'];
          if (prompt.startsWith('Extract')) chunks = [await background.promise];
          if (prompt.startsWith('Summarize')) {
            if (posts.length === 2) return new Response(null, { status: 500 });
            chunks = ['Finished.'];
          }
          if (prompt.endsWith('Send it')) chunks = ['Send the report to Sam?'];
          if (prompt.endsWith('Yes')) chunks = ['[[task]] Send report to Sam\nOK.'];
          return new Response(chunks.map(content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n').join('') + 'data: [DONE]\n');
        },
      }),
      host, t: translate, now: () => 0,
      bots: { list: async () => [bot], get: async () => bot },
      rooms: { onlyPerson: () => true, publishBots() {}, voiceSeat: async () => ({ startedAt: 0, valid: () => true }) },
      memory: { async list({ layer }) {
        reads++;
        if (layer !== bot.id) throw new Error('wrong layer');
        return [entry, { ...entry, tier: 'archive' }, { ...entry, tier: 'workspace', workspace: 'elsewhere' },
          { ...entry, sources: [source, { kind: 'message', quote: 'private' }] },
          { ...entry, sources: [{ ...source, quote: 'removed' }] }];
      } },
      channels: {
        read: async () => ({ posts: kind === 'thread' ? [
          { id: 'existing', text: 'Friday' }, { threadId: 'existing', text: 'Report due' },
          { threadId: 'another', text: 'private' }, { threadId: 'existing', deletedAt: 1, text: 'removed' },
        ] : [] }),
        get: async () => ({ id: 'ch', kind: room.kind === 'dm' ? 'dm' : 'channel', botId: bot.id, members: [bot.id] }),
        async post(args, author) {
          posts.push({ ...args, author });
          if (kind === 'failure') return;
          host.callTaskQueued({ ...args, id: 'root' }, bot.id, 'item');
          events.push('queued');
        },
      },
      voice: {
        botReason: async () => null, botReady: () => true, prepareBot: async () => {}, endBots() {},
        onSpeech(fn) { speech = fn; },
        async speakBot({ text, stream, signal, played, started }) {
          if (stream) text = (await Array.fromAsync(stream)).join('');
          started();
          played(text);
          events.push(text);
          if (text === 'Finished.') {
            summarySignal = signal;
            await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
          }
        },
      },
      transcript: { task: ({ row }) => rows.push(row), botPartial() {}, botFinal: () => true },
    });
    const actor = { connId: 'a', workspaceId: null };
    await turns.start(actor, ref);
    if (kind !== 'dm') await turns.run('call.bot.add', actor, { ...ref, requestId: 'add', botId: bot.id });
    const input = { callId: 'call', row: { id: 'one', at: 0, phase: 'final', text: 'Check dates',
      speaker: { kind: 'person', id: 'user', name: 'A' } } };
    await turns.onHumanFinal(input);
    await turns.onHumanFinal(input);
    const body = translate('channels:call.v2.task.request', { title: 'Check dates', transcript: 'A: Check dates' });
    t.ok(kind + ' 一発言一件で発言者名と文脈を渡す', posts.length === 1 && posts[0].author.uid === 'user'
      && posts[0].text === `@Owl\n\n${body}` && rows.length === 1);
    t.ok(kind + ' 投稿本文に話者と発言が残る', posts[0]?.text.includes('A: Check dates'));
    if (kind === 'failure') {
      t.ok('届かなければ受け付けの声を出さない', rows[0]?.task.status === 'failed'
        && events.at(-1) === translate('channels:call.v2.task.handoffFailed'));
    } else {
      t.ok(kind + ' 渡し先と受付の順序', rows[0]?.task.target.threadId === (kind === 'dm' ? null : kind === 'thread' ? 'existing' : 'root')
        && events.slice(-2).join() === 'queued,I will check.');
      speech('call');
      host.callTaskState(['other'], 'done', 'Unrelated');
      host.callTaskState(['item'], 'working');
      host.callTaskState(['item'], 'done', 'Checked dates.');
      host.callTaskState(['item'], 'failed');
      await new Promise(setImmediate);
      t.ok(kind + ' 同じ札だけを更新し発話中は待つ', !summarySignal && rows.map(r => r.task.status).join() === 'accepted,working,done'
        && new Set(rows.map(r => r.id)).size === 1);
      if (kind === 'dm') turns.end('call');
      turns.onHumanDrop('call');
      await new Promise(setImmediate);
      speech('call');
      t.ok(kind + ' 区切りで話し割り込みで止まる。終了後は話さない', kind === 'dm' ? !summarySignal : summarySignal?.aborted);
    }
    if (kind === 'thread') {
      t.ok('要点が未完成でも即答でき、同じ場所に残る記憶の引用だけで要点を作る',
        prompts[0].includes('"quotes":["Friday"]') && prompts[0].includes('Report due')
        && !/private|removed/.test(prompts[0]) && !prompts[1].includes('Shared notes'));
      background.resolve('Friday deadline');
      await new Promise(setImmediate);
      const say = text => turns.onHumanFinal({ ...input, row: { ...input.row, id: text, text } });
      await say('Send it');
      t.ok('変更の対象と内容を確認する指示があり、確認中は渡さない',
        prompts.at(-1).includes('restate the target and content') && prompts.at(-1).includes('requester explicitly confirms')
        && events.at(-1) === 'Send the report to Sam?' && posts.length === 1);
      await say('Yes');
      t.ok('肯定と確認のやり取りを添えて依頼を渡す', posts.length === 2 && posts[1].text.includes('Send report to Sam')
        && posts[1].text.includes('Send the report to Sam?') && posts[1].text.includes('A: Yes'));
      t.ok('参加時の要点を読み直さず毎回使う', reads === 1 && prompts.slice(-2).every(p => p.includes('Friday deadline')));
      host.callTaskState(['item'], 'done', 'Sent. Delivered. Confirmed. More details.');
      await new Promise(setImmediate);
      t.ok('要約の一時的な失敗ではキーの案内を出さず本文の先頭を読む',
        events.at(-1) === 'Sent. Delivered. Confirmed.' && turns.live('call').bots[0].fallback === undefined);
    }
    turns.end('call');
  }
}
