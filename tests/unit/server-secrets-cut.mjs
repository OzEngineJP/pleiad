// 秘密の値が文字列の切れ目にまたがっても、画面へ出る前に伏せることをサーバー越しに確かめる（fake バックエンド）。値は架空。
// 送る時の伏せ字は値と完全一致する部分だけを置き換えるので、先に切ると値の前半が残る。見る切れ目:
//   - ツールの結果（開き直した履歴と、走っている会話を開いた時の畳んだ発言）
//   - 大きいツールの入力の頭出し（lazyInput）
//   - スレッドの要約に出す最後の返事の 1 行
//   - 会話の検索の抜粋・送信済みのメッセージ・会話の頭（検索の写しは別のスレッドで切る）
//   - Devin の ACP の値を貯める上限・投稿の引用と通知の書き出し・会話や任せた作業の題・検索の写しに持つツールの入力・ほかへ見せる要約
//     （サーバーと同じ伏せる口を渡して、直に見る）
// ほかの PC へ送る口は tests/unit/remote-agent.mjs。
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
import { threadTitle, THREAD_TITLE_MAX } from '../../core/channels/threads.mjs';
import { promptTitle } from '../../core/prompt-title.mjs';
import { taskTitle } from '../../core/task-title.mjs';
import { toolInputText } from '../../core/session-search.mjs';
import { redactForPeer } from '../../core/redact.mjs';
import { ROOT_TEXT_MAX, SENT_TEXT_MAX } from '../../core/ops/sessions.mjs';

export const name = 'server-secrets-cut';
export const title = '秘密の値が切れ目にまたがっても、前半を画面へ出さない（ツール結果・入力の頭・スレッドの要約）';

const TOKEN = 'tok-cut-' + 'q'.repeat(28);
const PASS_TOKEN = 'tok-pass-' + 'p'.repeat(27);
const PRIVATE_TOKEN = 'tok-private-' + 'v'.repeat(24);
const PASS_HEAD = PASS_TOKEN.slice(0, 8);
const PRIVATE_HEAD = PRIVATE_TOKEN.slice(0, 8);
/** 値を切れ目の何字手前から始めるか */
const LEAD = 10;
/** 値の先頭。切った後にこれが出ていたら漏れている（要約は切る位置が 1 字手前になるので、LEAD より短く見る） */
const HEAD = TOKEN.slice(0, 8);
/** スレッドの要約に出す最後の返事の字数（core/channels/service.mjs の LAST_REPLY_MAX） */
const REPLY_MAX = 120;
/** 切る所（max 字目）の少し手前から値を始める */
const straddleWith = (token, max, fill = 'x', tail = ' tail') => fill.repeat(max - LEAD) + token + tail;
const straddle = (max, fill = 'x', tail = ' tail') => straddleWith(TOKEN, max, fill, tail);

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
    for (const [label, cut] of [
      ['添付だけのスレッドの題', threadTitle('', { attachments: [{ name: straddle(THREAD_TITLE_MAX) }] })],
      ['会話の題', promptTitle(straddle(80, 't'))],
      ['任せた作業の題', taskTitle(null, straddle(40, 'k'))],
      ['検索の写しに持つツールの入力', toolInputText([{ input: { command: straddle(400, 'i') } }])],
      ['ほかへ見せる要約', redactForPeer(straddle(100, 'p'), 100)],
    ]) t.ok(`${label}の切れ目に値の前半が無い`, Boolean(cut) && !masker.json(cut).includes(HEAD), cut);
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
    await invoke('secrets.save', { kind: 'secret', label: 'PASS_TOKEN', value: PASS_TOKEN, env: { name: 'PASS_TOKEN', scope: 'all' } });
    await invoke('secrets.save', { kind: 'secret', label: 'PRIVATE_TOKEN', value: PRIVATE_TOKEN, env: { name: 'PRIVATE_TOKEN', scope: { folders: [path.join(scratch, 'elsewhere')] } } });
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
    const shown = JSON.stringify(steps[1].input).replace(TOKEN, '***');
    t.ok('入力の署名と長さは伏せた後のもの', write?.lazyInput?.sig === inputSig(JSON.parse(shown)) && write.lazyInput.size === shown.length);
    const query = new URLSearchParams({ sessionId, id: write.id, sig: write.lazyInput.sig, token: server.token });
    const input = await fetch(`http://127.0.0.1:${server.port}/tool-input?${query}`);
    t.ok('伏せた後の署名で入力の全文を開ける', input.ok && await input.text() === shown);

    await invoke('settings.set', { key: 'botEnabled', value: true });
    const channel = await invoke('channels.create', { name: 'cut' });
    const root = await invoke('channels.post', { channelId: channel.id, text: 'root' });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: straddle(REPLY_MAX, 'r') });
    const read = await invoke('channels.read', { channelId: channel.id });
    const last = read.summaries?.[root.id]?.last;
    t.ok('スレッドの要約の最後の返事に値の前半が無い', Boolean(last?.text) && !last.text.includes(HEAD), JSON.stringify(last));

    const say = async text => {
      const { sessionId: id } = await c.cmd('newSession', { backend: 'fake', cwd: scratch });
      await c.runTurn({ sessionId: id, prompt: `echo:${text}` });
      return id;
    };
    // 抜粋は一致の手前から 140 字。返答の 130 字目から値を始める
    const found = await say(`zzneedle ${'n'.repeat(121)}${TOKEN}`);
    const long = await say(straddle(SENT_TEXT_MAX - 'echo:'.length, 's'));
    const headed = await say(straddle(ROOT_TEXT_MAX - 'echo:'.length, 'h'));
    const until = async (run, ready) => {
      for (const end = Date.now() + 15_000; ; await new Promise(r => setTimeout(r, 100))) {
        const value = await run();
        if (ready(value) || Date.now() > end) return value;
      }
    };

    // 会話に束縛された AI の読み取り: その会話に渡している値は残し、渡していない値は伏せる
    const readHolder = await say(`zzread ${PASS_TOKEN} ${PRIVATE_TOKEN}`);
    const cutHolder = await say(straddleWith(PRIVATE_TOKEN, 100, 'r'));
    const controlTurn = await c.runTurn({ sessionId: null, prompt: 'control-info', cwd: scratch, backend: 'fake', mode: 'default' }, { ms: 30_000 });
    const controlInfo = JSON.parse((await c.cmd('loadSession', { sessionId: controlTurn.sessionId })).messages.at(-1).text);
    const op = async (name, args = {}) => (await fetch(`http://127.0.0.1:${server.port}/api/ops/${name}`, {
      method: 'POST', headers: { authorization: `Bearer ${controlInfo.token}`, 'content-type': 'application/json' }, body: JSON.stringify(args),
    })).json();
    const agentRoots = await until(() => op('sessions.roots'), v => v.result?.roots?.some(r => r.sessionId === readHolder && r.first));
    const rootText = agentRoots.result.roots.find(r => r.sessionId === readHolder)?.first?.text ?? '';
    t.ok('会話の書き出しにも読み手の範囲を適用する', rootText.includes(PASS_TOKEN) && rootText.includes('***') && !rootText.includes(PRIVATE_HEAD));
    const agentRead = await op('sessions.read', { sessionId: readHolder, before: 4, after: 4, maxChars: 1000 });
    const agentReadText = JSON.stringify(agentRead.result);
    t.ok('AI の読み取りは、その会話に渡している秘密を残し、渡していない秘密を伏せる',
      agentRead.status !== 403 && agentReadText.includes(PASS_TOKEN) && !agentReadText.includes(PRIVATE_HEAD) && agentReadText.includes('***'), agentReadText);
    const agentCut = await op('sessions.read', { sessionId: cutHolder, before: 4, after: 4, maxChars: 100 });
    const agentCutText = JSON.stringify(agentCut.result);
    t.ok('AI の読み取りは 1 件を切る前に伏せ、切れ目の前後に値を残さない',
      agentCutText.includes('***') && !agentCutText.includes(PRIVATE_HEAD) && !agentCutText.includes(PRIVATE_TOKEN.slice(-8)), agentCutText);
    const humanReadText = JSON.stringify(await invoke('sessions.read', { sessionId: readHolder, before: 4, after: 4, maxChars: 1000 }));
    t.ok('読んでいる会話が分からない読み取りは、渡している値も含めて全部伏せる', !humanReadText.includes(PASS_HEAD) && !humanReadText.includes(PRIVATE_HEAD), humanReadText);

    const agentSearch = await until(() => op('sessions.search', { query: 'zzread' }), v => v.result?.sessions?.some(s => s.sessionId === readHolder && s.hits.length));
    const agentSearchText = JSON.stringify(agentSearch.result);
    t.ok('会話の検索でも、渡している秘密を残し、渡していない秘密を抜粋を切る前に伏せる',
      agentSearchText.includes(PASS_TOKEN) && !agentSearchText.includes(PRIVATE_HEAD), agentSearchText);

    await invoke('channels.post', { channelId: channel.id, text: `zzchan ${PASS_TOKEN} ${PRIVATE_TOKEN}` });
    const agentChannelRead = await op('channels.read', { channelId: channel.id });
    const agentChannelText = JSON.stringify(agentChannelRead.result);
    t.ok('チャンネルの読み取りでも、渡している秘密を残し、渡していない秘密を伏せる',
      agentChannelText.includes(PASS_TOKEN) && !agentChannelText.includes(PRIVATE_HEAD), agentChannelText);
    const agentChannelSearch = await op('channels.search', { query: 'zzchan', channelId: channel.id });
    const agentChannelSearchText = JSON.stringify(agentChannelSearch.result);
    t.ok('チャンネルの検索でも、渡している秘密を残し、渡していない秘密を抜粋を切る前に伏せる',
      agentChannelSearchText.includes(PASS_TOKEN) && !agentChannelSearchText.includes(PRIVATE_HEAD), agentChannelSearchText);

    const hits = await until(() => invoke('sessions.search', { query: 'zzneedle' }), v => v.sessions.some(s => s.sessionId === found && s.hits.length));
    const excerpts = JSON.stringify(hits.sessions);
    t.ok('会話の検索の抜粋の切れ目に値の前半が無い', excerpts.includes('zzneedle') && !excerpts.includes(HEAD), show(hits.sessions));
    const sent = await until(() => invoke('sessions.sentMessages', { limit: 20 }), v => v.items.some(i => i.sessionId === long));
    const sentText = sent.items.find(i => i.sessionId === long)?.text ?? '';
    t.ok('送信済みのメッセージの切れ目に値の前半が無い', sentText.length > 0 && !sentText.includes(HEAD), show(sentText) || JSON.stringify(sent.items.map(i => [i.sessionId === long, i.text.length])));
    const roots = await until(() => invoke('sessions.roots', {}), v => v.roots.some(r => r.sessionId === headed && r.first));
    const first = roots.roots.find(r => r.sessionId === headed)?.first?.text ?? '';
    t.ok('会話の頭の切れ目に値の前半が無い', first.length > 0 && !first.includes(HEAD), show(first) || `len=${first.length}`);
  } finally {
    c.close();
    await server.stop();
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}
