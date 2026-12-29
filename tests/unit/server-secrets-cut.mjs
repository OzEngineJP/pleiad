// 秘密の値が文字列の切れ目にまたがっても、画面へ出る前に伏せることをサーバー越しに確かめる（fake バックエンド）。値は架空。
// 送る時の伏せ字は値と完全一致する部分だけを置き換えるので、先に切ると値の前半が残る。見る切れ目:
//   - ツールの結果（開き直した履歴と、走っている会話を開いた時の畳んだ発言）
//   - 大きいツールの入力の頭出し（lazyInput）
//   - スレッドの要約に出す最後の返事の 1 行
//   - Devin の ACP の値を貯める上限・投稿の引用と通知に出す書き出し（サーバーと同じ伏せる口を渡して、直に見る）
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { MAX_RESULT_CHARS } from '../../core/backends/shared.mjs';
import { INPUT_HEAD, LAZY_MIN, inputSig } from '../../web/history-sync.mjs';
import { createDevinMapper, MAX_DEVIN_TOOL_CHARS } from '../../core/backends/devin-normalize.mjs';
import { createSecretMasker } from '../../core/secret-mask.mjs';
import { setBeforeCut } from '../../web/before-cut.mjs';
import { firstLineExcerpt, replyExcerpt } from '../../web/channels/reply-excerpt.mjs';

export const name = 'server-secrets-cut';
export const title = '秘密の値が切れ目にまたがっても、前半を画面へ出さない（ツール結果・入力の頭・スレッドの要約）';

const TOKEN = 'tok-cut-' + 'q'.repeat(28);
/** 値を切れ目の何字手前から始めるか */
const LEAD = 10;
/** 値の先頭。切った後にこれが出ていたら漏れている（要約は切る位置が 1 字手前になるので、LEAD より短く見る） */
const HEAD = TOKEN.slice(0, 8);
/** スレッドの要約に出す最後の返事の字数（core/channels/service.mjs の LAST_REPLY_MAX） */
const REPLY_MAX = 120;
/** 切る所（max 字目）の少し手前から値を始める */
const straddle = (max, fill = 'x', tail = ' tail') => fill.repeat(max - LEAD) + TOKEN + tail;

/** 実の CLI や端末の通知が要らない切り口は、関数に直に流す */
function directCuts(t) {
  const masker = createSecretMasker();
  masker.set([TOKEN]);
  setBeforeCut(text => masker.json(text));
  try {
    const events = [];
    const devin = createDevinMapper('s', e => events.push(e));
    devin.beginTurn('run');
    // 上限は鍵の名前の分も使う
    devin.accept({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'Run', status: 'running',
      rawInput: { command: straddle(MAX_DEVIN_TOOL_CHARS - 'command'.length, 'd', 'd'.repeat(100)) } });
    const sent = masker.json(JSON.stringify([events, devin.messages()]));
    t.ok('Devin の値の上限の切れ目に値の前半が無い', sent.includes('***') && !sent.includes(HEAD), sent.slice(-200));
    const post = { text: straddle(72, 'e') };
    const excerpts = masker.json(JSON.stringify([replyExcerpt(post), firstLineExcerpt(post)]));
    t.ok('引用と通知の書き出しの切れ目に値の前半が無い', excerpts.includes('***') && !excerpts.includes(HEAD), excerpts);
  } finally { setBeforeCut(null); }
}

export default async function (t) {
  directCuts(t);
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-secrets-cut-')));
  const gates = await createFakeGates(scratch);
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', ...gates.env }, dataDir: path.join(scratch, 'data'), timeoutMs: 60_000 });
  const c = await open({ port: server.port, token: server.token });
  const invoke = (op, args = {}) => c.cmd('invoke', { op, args });
  const show = value => { const s = JSON.stringify(value), at = s.indexOf(HEAD); return at < 0 ? '' : s.slice(Math.max(0, at - 40), at + 60); };
  try {
    await invoke('secrets.save', { kind: 'secret', label: 'CUT_TOKEN', value: TOKEN, env: { name: 'CUT_TOKEN', scope: 'all' } });
    const { sessionId } = await c.cmd('newSession', { backend: 'fake', cwd: scratch });
    const steps = [
      { tool: 'Bash', input: { command: 'print' }, result: straddle(MAX_RESULT_CHARS, 'x', ' tail' + 'w'.repeat(100)), ms: 1 },
      { tool: 'Write', input: { file_path: 'a.txt', content: straddle(INPUT_HEAD, 'y', 'z'.repeat(LAZY_MIN)) }, result: 'ok', ms: 1 },
      { text: 'done' },
      { text: 'more' },
      { gate: 'cut' },
    ];
    const from = c.mark();
    const turn = c.runTurn({ sessionId, prompt: `steps:${JSON.stringify({ steps })}` });
    await c.waitFor(e => e.type === 'text.delta' && e.sessionId === sessionId && e.text.includes('more'), { from, ms: 20_000 });
    const live = await c.cmd('loadSession', { sessionId, live: true, lazyInput: true });
    const liveCalls = live.messages.flatMap(m => m.toolCalls ?? []);
    t.ok('走っている会話を開くと、畳んだ発言の切れ目に値の前半が無い',
      liveCalls.length === 2 && !JSON.stringify(live.messages).includes(HEAD), show(live.messages) || `calls=${liveCalls.length}`);
    await gates.open('cut');
    await turn;

    const loaded = await c.cmd('loadSession', { sessionId, lazyInput: true });
    const calls = loaded.messages.flatMap(m => m.toolCalls ?? []);
    const result = calls.find(call => call.name === 'Bash')?.result;
    t.ok('開き直した履歴のツール結果の切れ目に値の前半が無い（切った印は付く）',
      result?.truncated === true && result.text.includes('***') && !result.text.includes(HEAD), show(result));
    const write = calls.find(call => call.name === 'Write');
    t.ok('大きいツール入力の頭出しに値の前半が無い', Boolean(write?.lazyInput) && !write.input.content.includes(HEAD), show(write?.input));
    t.ok('入力の全文を取る口の署名は、伏せる前の入力のまま（行を開ける）', write?.lazyInput?.sig === inputSig(steps[1].input), JSON.stringify(write?.lazyInput));

    await invoke('settings.set', { key: 'botEnabled', value: true });
    const channel = await invoke('channels.create', { name: 'cut' });
    const root = await invoke('channels.post', { channelId: channel.id, text: 'root' });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: straddle(REPLY_MAX, 'r') });
    const read = await invoke('channels.read', { channelId: channel.id });
    const last = read.summaries?.[root.id]?.last;
    t.ok('スレッドの要約の最後の返事に値の前半が無い', Boolean(last?.text) && !last.text.includes(HEAD), JSON.stringify(last));
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}
