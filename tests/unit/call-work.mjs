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
    let speech, summarySignal;
    const host = {
      botEnablement: { allowed: () => true },
      getBackend: () => ({ capabilities: { internalCall: true }, internalTurn() {} }),
      internalCall: async ({ prompt }) => ({ text: prompt.startsWith('Summarize')
        ? 'Finished.' : '[[task]] Check dates\nI will check.' }),
    };
    const translate = i18n.getFixedT(kind === 'thread' ? 'ja' : 'en');
    const turns = createCallBots({
      replyRoute: () => kind === 'thread' ? {
        endpoint: { kind: 'openrouter', authorization: async () => '', baseUrl: 'https://example.invalid' },
        fetchImpl: async (_url, options) => {
          const chunks = options.body.includes('Summarize') ? ['Finished.'] : ['[[ta', 'sk]] Check dates', '\nI will check.'];
          return new Response(chunks.map(content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n').join('') + 'data: [DONE]\n');
        },
      } : undefined,
      host, t: translate, now: () => 0,
      bots: { list: async () => [bot], get: async () => bot },
      rooms: { onlyPerson: () => true, publishBots() {}, voiceSeat: async () => ({ startedAt: 0, valid: () => true }) },
      channels: {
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
        async speakBot({ text, signal, played, started }) {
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
    turns.end('call');
  }
}
