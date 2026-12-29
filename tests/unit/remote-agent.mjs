// 端末の AI からの委譲の口 /agent（ホストの側。core/remote/agent-port.mjs、docs/specs/remote-relay.md）。
// 中継（relay/server.mjs）をこのプロセスで立て、fake バックエンドのサーバーを別プロセスで立て、試験用の端末（tests/lib/remote-device.mjs）から
// /agent を開く。LLM もネットワークも使わない。許可（既定オフ・デスクトップ版の端末だけ・人だけが変える）・防火壁・委譲と状態と完了・
// 承認モードの継承と引き上げの確かめ・上限・出どころ・承認の中継と人の答え（受領証・1 回だけ・ほかの端末は答えられない）・取り消しで止まる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRelay } from '../../relay/server.mjs';
import { startServer } from '../lib/server.mjs';
import { createFakeGates } from '../lib/fake-gate.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { pairDevice, connectDevice } from '../lib/remote-device.mjs';
import { openAgent, requesterOf } from '../lib/remote-agent-client.mjs';
import { checkPath } from '../../core/remote/forward.mjs';
import { createAgentPort } from '../../core/remote/agent-port.mjs';
import { viewMessages, viewCursor, trimViewMessage, viewAnswer, viewInstructions, pickDescendants, VIEW_LIMITS } from '../../core/remote/agent-view.mjs';
import { maskOutput, MASK } from '../../core/ops/registry.mjs';
import { hostViewCursor, joinHostView, hostTreeRows, mergeHostTree, hostRowStale, hostRowRunning, HOST_ROW_STALE_MS } from '../../web/host-view.mjs';
import { injectTaskInstructions, instructionView, INSTRUCTION_FIELDS } from '../../web/task-instructions.mjs';
import { streamMessages } from '../../web/stream-messages.mjs';
import { createCardRoll } from '../../web/card-roll.mjs';
import { AGENT_OPS, AGENT_LIMITS, REMOTE_TASK_FIELDS, remoteOwnerId, parseRemoteOwner, normalizeRequester, normalizeRequesterBilling, relayReceipt, RESULT_PAGE } from '../../core/remote/agent-protocol.mjs';
import { openRaw, dbPath, conversationTable } from '../../core/db.mjs';

export const name = 'remote-agent';
export const title = '端末の AI からの委譲の口（/agent）: 許可・防火壁・委譲と状態・承認モード・上限・承認の中継と人の答え・取り消し';

const SECRET = crypto.randomBytes(32).toString('base64url');
const within = (p, ms, label) => {
  let timer;
  return Promise.race([Promise.resolve(p).finally(() => clearTimeout(timer)), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${label} が ${ms}ms で終わらない`)), ms); })]);
};

export default async function (t) {
  // ---- 純粋な部品
  t.ok('仮の親の ID は remote:<deviceId>:<会話> で、読み戻せる', (() => {
    const id = remoteOwnerId('dABC', 'sess:with:colon');
    const p = parseRemoteOwner(id);
    return id === 'remote:dABC:sess:with:colon' && p?.deviceId === 'dABC' && p?.sessionId === 'sess:with:colon' && parseRemoteOwner('local-session') === null && parseRemoteOwner('remote:x:') === null;
  })());
  t.ok('依頼元の正規化: 会話の ID が無ければ null、承認モードの不明な値は弱い側へ', (() => {
    const bad = normalizeRequester({ title: 'x' });
    const weak = normalizeRequester({ sessionId: 's', mode: { scope: 'root', autonomy: 'always', enforced: 'yes' } });
    return bad === null && weak.mode.scope === 'workspace' && weak.mode.autonomy === 'ask' && weak.mode.enforced === false;
  })());
  t.ok('払う先の正規化: 無ければ載せない（古い端末）・null は個人・文字列は組織・壊れた値と払えない印は unavailable', (() => {
    const of = billing => normalizeRequester({ sessionId: 's', ...(billing === undefined ? {} : { billing }) })?.billing;
    return of(undefined) === undefined && normalizeRequesterBilling(undefined) === null
      && JSON.stringify(of({ workspaceId: null })) === '{"workspaceId":null}'
      && JSON.stringify(of({ workspaceId: ' org-1 ' })) === '{"workspaceId":"org-1"}'
      && [null, 'oops', [], {}, { workspaceId: '' }, { workspaceId: 3 }, { workspaceId: 'a\nb' }, { workspaceId: 'x'.repeat(201) }, { workspaceId: 'org', unavailable: true }]
        .every(b => JSON.stringify(of(b)) === '{"unavailable":true}');
  })());
  t.ok('受領証は承認の ID・タスク・道具・入力に結ばれる', (() => {
    const a = relayReceipt({ id: '1', taskId: 't', toolName: 'x', input: { a: 1 }, salt: 's' });
    return a === relayReceipt({ id: '1', taskId: 't', toolName: 'x', input: { a: 1 }, salt: 's' })
      && a !== relayReceipt({ id: '2', taskId: 't', toolName: 'x', input: { a: 1 }, salt: 's' })
      && a !== relayReceipt({ id: '1', taskId: 't', toolName: 'x', input: { a: 2 }, salt: 's' })
      && a !== relayReceipt({ id: '1', taskId: 't', toolName: 'x', input: { a: 1 }, salt: 'z' });
  })());
  t.ok('防火壁: /agent は接続口が自分で受ける（checkPath は通すが、forwardStream はローカルへ通さない）', checkPath('/agent')?.pathname === '/agent');

  // ---- 経過の読み出しの絞り込み（運ぶ前に絞る。docs/specs/remote-relay.md）
  {
    const big = 'x'.repeat(10_000);
    const trimmed = trimViewMessage({ role: 'assistant', text: 'a'.repeat(20_000), thinking: big, uuid: 'u1', toolCalls: [{ id: 'c1', name: 'Bash', input: { command: big, n: 1, nested: { img: 'data:image/png;base64,AAAA' } }, result: { text: big, isError: false, secret: 'drop-me' } }],
      attachments: [{ name: 'a.png', mime: 'image/png', data: 'data:image/png;base64,ZZZZ' }] });
    t.ok('発言の絞り込み: 本文は 16 KB・考えた内容は 4 KB・ツールの入力と出力は 1 つ 2 KB まで', trimmed.text.length <= VIEW_LIMITS.text + 1 && trimmed.thinking.length <= VIEW_LIMITS.thinking + 1
      && trimmed.toolCalls[0].input.command.length <= VIEW_LIMITS.field + 1 && trimmed.toolCalls[0].result.text.length <= VIEW_LIMITS.field + 1 && trimmed.toolCalls[0].result.truncated === true && trimmed.toolCalls[0].input.n === 1);
    t.ok('画像は枠だけ（data URI・添付の中身は運ばない）、ツールの出力の余計な項目も落とす', trimmed.toolCalls[0].input.nested.img === '' && trimmed.attachments[0].omitted === true && trimmed.attachments[0].data === undefined && trimmed.toolCalls[0].result.secret === undefined);
    const many = Array.from({ length: 100 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `m${i}`, uuid: `u${i}` }));
    const first = viewMessages(many);
    t.ok('初回は末尾 40 発言（古い分は省き、from がその位置・total が総数）', first.messages.length === 40 && first.from === 60 && first.total === 100 && first.full === true && first.messages[0].text === 'm60');
    const cursor = viewCursor(first.from, first.messages);
    t.ok('続きの位置は、持っている末尾の数発言を取り直す位置（その前の 1 件の署名つき）', cursor.from === 60 + 40 - VIEW_LIMITS.resend && Number.isFinite(cursor.check));
    const grown = viewMessages([...many, { role: 'assistant', text: 'new1' }, { role: 'user', text: 'new2' }], cursor);
    t.ok('続きは cursor から先の発言だけ（全量ではない）', grown.full === false && grown.from === cursor.from && grown.messages.length === 102 - cursor.from && grown.messages.at(-1).text === 'new2', JSON.stringify([grown.full, grown.from, grown.messages.length]));
    const rewritten = viewMessages(many.map((m, i) => (i === cursor.from - 1 ? { ...m, text: 'changed' } : m)), cursor);
    t.ok('持っている先頭と署名が合わなければ、末尾から読み直す（full）', rewritten.full === true && rewritten.from === 60);
    const stale = viewMessages(many, { from: 10, check: 1 });
    t.ok('古すぎる位置（省いた範囲）も末尾から読み直す', stale.full === true && stale.from === 60);
    const heavy = viewMessages(Array.from({ length: 60 }, () => ({ role: 'assistant', text: 'y'.repeat(16_000) })));
    t.ok('発言は答えの予算に収め、収まらない分は古い方から省く', Buffer.byteLength(JSON.stringify(heavy.messages)) <= VIEW_LIMITS.bodyBytes && heavy.from > 20 && heavy.messages.length < 40 && heavy.full === true, JSON.stringify([heavy.from, heavy.messages.length]));
    t.ok('端末の AI の依頼（AGENT_OPS）に読み出しは入っていない', !AGENT_OPS.includes('view') && AGENT_OPS.length === 7);
  }

  // ---- 答えの大きさ: 日本語・ツールの多い発言、発言の外（task・追加の指示・子孫の要約）を足しても口の上限を超えない
  {
    const ja = n => 'あ'.repeat(n);
    const frameBytes = result => Buffer.byteLength(JSON.stringify({ t: 'viewed', id: 'a1', ok: true, result }));
    // 1 件に並列のツールが 20 個（入力と出力は日本語 3,000 字）。前は 1 件で 373 KB になり、末尾にある間は毎回 TOO_LARGE だった
    const toolHeavy = { role: 'assistant', text: ja(500), toolCalls: Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, name: 'Edit', input: { file_path: 'a', old_string: ja(3000), new_string: ja(3000) }, result: { text: ja(3000) } })) };
    const one = trimViewMessage(toolHeavy);
    t.ok('ツールの多い日本語の発言 1 件も 48 KB に収める（一段絞る。ツールの名前と順は残す）', Buffer.byteLength(JSON.stringify(one)) <= VIEW_LIMITS.messageBytes && one.toolCalls.length === 20 && one.toolCalls[0].name === 'Edit' && one.toolCalls[0].result.truncated === true, String(Buffer.byteLength(JSON.stringify(one))));
    const huge = { role: 'assistant', text: ja(20_000), toolCalls: Array.from({ length: 60 }, (_, i) => ({ id: `t${i}`, name: 'Write', input: Object.fromEntries(Array.from({ length: 30 }, (_, k) => [`k${k}`, ja(400)])), result: { text: ja(400) } })) };
    const framed = trimViewMessage(huge);
    t.ok('二段に絞っても大きすぎる発言は枠だけ（本文の頭とツールの名前。viewOmitted）', framed.viewOmitted === true && framed.toolCalls.length === VIEW_LIMITS.toolCalls && framed.toolCalls.every(c => c.input === null) && Buffer.byteLength(JSON.stringify(framed)) <= VIEW_LIMITS.messageBytes);
    const keys = trimViewMessage({ role: 'assistant', text: '', toolCalls: [{ id: 'k', name: 'X', input: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, i])) }] });
    t.ok('ツールの入力のキーの数も絞る（50 まで）', Object.keys(keys.toolCalls[0].input).length === VIEW_LIMITS.keys);
    t.ok('考えた内容が文字列でなくても、絞ってから運ぶ', trimViewMessage({ role: 'assistant', text: '', thinking: { a: 'z'.repeat(10_000), b: 'data:image/png;base64,AA' } }).thinking.a.length <= VIEW_LIMITS.field + 1
      && trimViewMessage({ role: 'assistant', text: '', thinking: { b: 'data:image/png;base64,AA' } }).thinking.b === '');
    const tailOnly = viewMessages([{ role: 'user', text: 'hi' }, toolHeavy]);
    t.ok('ツールの多い発言が末尾にあっても、答えに入る', tailOnly.messages.length === 2 && frameBytes(tailOnly) <= AGENT_LIMITS.messageBytes);
    const msgs = Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: ja(4000), at: i }));
    const extras = {
      task: { taskId: 'ply-task-x', title: ja(200), status: 'running', error: ja(500) }, sessionId: 's',
      instructions: viewInstructions(Array.from({ length: 20 }, (_, i) => ({ id: i, text: ja(1000), state: 'delivered' }))),
      descendants: Array.from({ length: 40 }, (_, i) => ({ taskId: `d${i}`, parentTaskId: 'ply-task-x', title: ja(80), status: 'failed', error: ja(500) })), descendantsOmitted: 0, waiting: false,
    };
    const full = viewAnswer(msgs, null, extras);
    t.ok('発言の外（task・追加の指示 20 件・子孫の要約 40 件。日本語）を足した答え全体が、口の上限の内側に収まる', frameBytes(full) <= AGENT_LIMITS.messageBytes && full.messages.length > 0 && full.instructions.length === 20 && full.descendants.length === 40 && full.full === true, String(frameBytes(full)));
    t.ok('答え全体の予算は、口の上限から余白を引いた値', VIEW_LIMITS.bodyBytes < AGENT_LIMITS.messageBytes && Buffer.byteLength(JSON.stringify(full)) <= VIEW_LIMITS.bodyBytes);
    t.ok('利用者の発言の総数（userCount）は、省いた古い分も数える', full.userCount === 30 && full.messages.filter(m => m.role === 'user').length < 30);
    // 口: 読み出しの答えが大きくても、TOO_LARGE にならずに届く
    const sent = []; const h = {};
    const port = createAgentPort({ allowed: () => true, hostName: () => 'h', invoke: async () => ({}), view: async () => viewAnswer([...msgs, toolHeavy], null, extras) });
    port.attach({ kind: 'ws', destroyed: false, localDone: false, on: (n, f) => { h[n] = f; }, accept: () => Promise.resolve(), send: m => { sent.push(JSON.parse(m)); return Promise.resolve(); }, close: () => Promise.resolve(), reset() {} }, { id: 'dL', name: 'l', platform: 'desktop' });
    await sleep(10);
    h.message(Buffer.from(JSON.stringify({ t: 'view', id: 'big', taskId: 'ply-task-x' })), true, () => {});
    await sleep(50);
    const big = sent.find(m => m.t === 'viewed' && m.id === 'big');
    t.ok('口: 日本語・ツールの多い発言と大きい追加の指示・子孫を含む答えも、TOO_LARGE にならずに届く', big?.ok === true && big.result.messages.at(-1).toolCalls?.length === 20, JSON.stringify(big).slice(0, 200));
  }

  // ---- 伏せ字と続きの位置: ホストは、端末の画面へ返す前の伏せ字（maskOutput）と同じ形で照合する
  {
    const withSecret = Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `m${i}`, toolCalls: i % 2 ? [{ id: `c${i}`, name: 'Login', input: { token: `tok-${i}`, password: 'pw' } }] : undefined }));
    const masked = trimViewMessage(withSecret[1]);
    t.ok('秘密らしい名前の欄は、運ぶ前に伏せる', masked.toolCalls[0].input.token === MASK && masked.toolCalls[0].input.password === MASK);
    // 端末の画面は、ops の invoke が返す前に maskOutput を通した答えを持つ
    let held = joinHostView({ base: 0, messages: [], sigs: [] }, maskOutput(viewMessages(withSecret)));
    let resends = 0;
    for (let n = 61; n <= 80; n++) {
      const grown = [...withSecret, ...Array.from({ length: n - 60 }, (_, i) => ({ role: 'assistant', text: `new${i}`, toolCalls: [{ id: `n${i}`, name: 'Login', input: { token: `x${i}` } }] }))];
      const reply = maskOutput(viewMessages(grown, hostViewCursor(held)));
      if (reply.full) resends++;
      held = joinHostView(held, reply);
    }
    t.ok('伏せた欄のある発言が続きの照合の位置に来ても、続きがつながる（末尾を読み直さない）', resends === 0 && held.messages.at(-1).text === 'new19', String(resends));
  }

  // ---- 子孫の要約の選び方・差し込み中の指示・孫の行の後始末
  {
    const rows = Array.from({ length: 50 }, (_, i) => ({ taskId: `d${i}`, status: i < 2 ? 'running' : 'completed', updatedAt: i < 2 ? 1 : 1000 + i }));
    const picked = pickDescendants(rows, { isLive: r => r.status === 'running' });
    t.ok('子孫の要約: 走っているもの・新しいものを優先して 40 件、省いた件数を返す（並びは元の順）', picked.rows.length === 40 && picked.omitted === 10
      && picked.rows.some(r => r.taskId === 'd0') && picked.rows.some(r => r.taskId === 'd49') && !picked.rows.some(r => r.taskId === 'd11') && picked.rows[0].taskId === 'd0');
    t.ok('子孫が 40 件以下なら、そのまま（省いた件数は 0）', pickDescendants(rows.slice(0, 5)).omitted === 0);
    const tail = [{ role: 'assistant', text: 'a' }, { role: 'user', text: 'second' }, { role: 'assistant', text: 'b' }];
    const sending = [{ id: 'i1', state: 'delivered' }, { id: 'i2', state: 'sending' }];
    const outTail = injectTaskInstructions(sending, tail);
    const shownTail = outTail.filter(x => x.role === 'instruction').map(x => x.instruction.id);
    t.ok('差し込み中の指示: ID で照合するので、末尾だけの筋でも件数では判定しない（届いた分は履歴が引き継ぎ、配送中は末尾に残る）',
      shownTail.join() === 'i2' && outTail.at(-1).instruction?.id === 'i2');
    const tree = [{ taskId: 'g1', rawStatus: 'running' }, { taskId: 'g2', rawStatus: 'completed' }, { taskId: 'g3', rawStatus: 'waiting' }];
    const now = 1_000_000;
    t.ok('孫の行: 読んだばかりの走っている行は古くない', !hostRowStale(tree[0], now - 1000, now) && !hostRowStale(tree[2], now - HOST_ROW_STALE_MS, now));
    t.ok('孫の行: 走っている印のまましばらく読めていない行・一度も読めていない行は古い（「動いている」に数えない）', hostRowStale(tree[0], now - HOST_ROW_STALE_MS - 1, now) && hostRowStale(tree[2], null, now));
    t.ok('孫の行: 終わった行は、読んだ時刻に関わらず古くない（状態は変わらない）', !hostRowStale(tree[1], null, now) && hostRowRunning(tree[0]) && !hostRowRunning(tree[1]));
    t.ok('孫の詳細の答えの task で、その行を置き換える', mergeHostTree(tree, [{ taskId: 'g1', rawStatus: 'completed' }]).find(r => r.taskId === 'g1').rawStatus === 'completed');
  }

  // ---- 承認・質問のカードの名簿（web/card-roll.mjs）: 同じ承認のカードを依頼元の会話と詳細の両方に持つ
  {
    const card = (name, log) => {
      const el = { isConnected: true, classList: { contains: () => false } };
      return { el, entry: { el, sending: () => false, fold: how => log.push(`${name}:${how.by}`), setOnline: on => log.push(`${name}:${on ? 'on' : 'off'}`) } };
    };
    const log = [];
    const roll = createCardRoll();
    const conv = card('conv', log), d1 = card('d1', log);
    roll.add('p1', conv.entry); roll.add('p1', d1.entry);
    // 詳細の読み直しで前のカードが外れても、依頼元の会話のカードは名簿に残る
    d1.el.isConnected = false;
    roll.prune();
    t.ok('名簿: 外れた詳細のカードだけを外し、依頼元の会話のカードは残す', roll.has('p1') && roll.of('p1').length === 1 && roll.of('p1')[0] === conv.entry);
    const d2 = card('d2', log);
    roll.add('p1', d2.entry);
    for (const e of roll.of('p1')) e.setOnline(false);
    roll.fold('p1', { by: 'host' });
    t.ok('名簿: オフラインの便り・決着は、同じ承認のカード全部に届き、畳んだら名簿から消える', log.join() === 'conv:off,d2:off,conv:host,d2:host' && !roll.has('p1'), log.join());
    const roll2 = createCardRoll();
    const only = card('x', []);
    roll2.add('p2', only.entry);
    for (let i = 0; i < 100; i++) { const c = card(`r${i}`, []); roll2.add('p2', c.entry); c.el.isConnected = false; roll2.prune(); }
    t.ok('名簿: 詳細の読み直しを繰り返しても、外れたカードを溜め込まない', roll2.of('p2').length === 1);
    only.el.isConnected = false;
    roll2.prune();
    t.ok('名簿: カードが全部外れたら、行ごと外す', !roll2.has('p2'));
  }

  // ---- 端末の画面が持つ側（web/host-view.mjs）: 続きをつなぐ・孫の並び
  {
    const msgs = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `m${i}` }));
    let held = joinHostView({ base: 0, messages: [], sigs: [] }, { ...viewMessages(msgs) });
    t.ok('最初の答えは末尾 40 件を、位置（base）つきで持つ（古い 10 件は省いた分）', held.base === 10 && held.messages.length === 40 && held.total === 50);
    const next = [...msgs, { role: 'assistant', text: 'new1' }, { role: 'user', text: 'new2' }];
    const reply = viewMessages(next, hostViewCursor(held));
    held = joinHostView(held, reply);
    t.ok('続きの答えは持っている先頭につながり、位置は変わらない（行が増えるだけ）', reply.full === false && held.base === 10 && held.messages.length === 42 && held.messages.at(-1).text === 'new2' && held.total === 52 && held.sigs.length === 42);
    const rewritten = viewMessages(next.map((m, i) => (i === 48 ? { ...m, text: 'changed' } : m)), hostViewCursor(held));
    const replaced = joinHostView(held, rewritten);
    t.ok('署名が合わない答え（full）は、持っている分を置き換える', rewritten.full === true && replaced.base === rewritten.from && replaced.messages.length === rewritten.messages.length);
    t.ok('持っているのが少ないうちは続きを頼まず、末尾から読み直す', hostViewCursor({ base: 0, messages: msgs.slice(0, 3), sigs: null }) === null);
    t.ok('位置が食い違う続きは、そのまま置き換える（つなぎ損ねない）', joinHostView(held, { messages: [{ role: 'user', text: 'x' }], from: 500, total: 501, full: false }).base === 500);
    const rows = [
      { taskId: 'g2', parentTaskId: 'r', sessionId: 's-g2', createdAt: 2 }, { taskId: 'g1', parentTaskId: 'r', sessionId: 's-g1', createdAt: 1 },
      { taskId: 'gg', parentTaskId: 'g1', sessionId: 's-gg', createdAt: 3 }, { taskId: 'lost', parentTaskId: 'unknown', sessionId: 's-l', createdAt: 0 },
    ];
    const tree = hostTreeRows('r', 's-r', rows, id => `hs:${id}`);
    t.ok('孫の並び: 兄弟は新しい順・子は親の直後・深さと親の印つき・親の分からない行は根の直下', tree.map(x => `${x.row.taskId}:${x.depth}:${x.parentKey}`).join(' ') === 'g2:1:hs:s-r g1:1:hs:s-r gg:2:hs:s-g1 lost:1:hs:s-r' && tree.find(x => x.row.taskId === 'g1').childCount === 1, tree.map(x => `${x.row.taskId}:${x.depth}`).join(' '));
    t.ok('子孫の混ぜ方: 根を読んだときは置き換え、孫の詳細を読んだときは同じ行を更新して足す', mergeHostTree([{ taskId: 'a', v: 1 }, { taskId: 'b', v: 1 }], [{ taskId: 'a', v: 2 }], { replace: true }).length === 1
      && mergeHostTree([{ taskId: 'a', v: 1 }, { taskId: 'b', v: 1 }], [{ taskId: 'a', v: 2 }, { taskId: 'c', v: 1 }]).map(r => `${r.taskId}${r.v}`).join() === 'a2,b1,c1');
  }

  // ---- 経過の読み出しの口だけの部品（サーバーなし）: 許可・未対応・件数だけの記録・口の種類
  {
    const sent = [];
    const handlers = {};
    const stream = { kind: 'ws', destroyed: false, localDone: false, on: (n, f) => { handlers[n] = f; }, accept: () => Promise.resolve(), send: m => { sent.push(JSON.parse(m)); return Promise.resolve(); }, close: () => Promise.resolve(), reset() {} };
    const audits = [];
    let permit = true;
    const calls = [];
    const port = createAgentPort({ allowed: () => permit, hostName: () => 'h', invoke: async () => ({}), audit: e => audits.push(e),
      view: async call => { calls.push(call); return { messages: [{ role: 'user', text: 'SECRET-BODY' }, { role: 'assistant', text: 'x' }], from: 0, total: 2, full: true }; } });
    port.attach(stream, { id: 'dV', name: 'v', platform: 'desktop' });
    await sleep(10);
    const ask = async (msg) => { const before = sent.length; handlers.message(Buffer.from(JSON.stringify(msg)), true, () => {}); await sleep(30); return sent.slice(before).find(m => m.t === 'viewed'); };
    t.ok('ready に view: true（読み出しを知っているホスト）が載る', sent.find(m => m.t === 'ready')?.view === true);
    t.ok('ready に機能の印（features。指示の受付位置・即時配送）が載る。口の版（v）は据え置き', (() => { const r = sent.find(m => m.t === 'ready'); return r?.v === 1 && r.features?.instructionAnchor === true && r.features?.instructionSteer === true; })(), JSON.stringify(sent.find(m => m.t === 'ready')));
    const ok = await ask({ t: 'view', id: 'v1', taskId: 'ply-task-1', cursor: { from: 2, check: 7, extra: 'x' } });
    t.ok('許可のある端末の読み出しは、deps.view に端末・taskId・cursor（from・check だけ）で渡る', ok.ok === true && calls[0].device.id === 'dV' && calls[0].taskId === 'ply-task-1' && JSON.stringify(calls[0].cursor) === JSON.stringify({ from: 2, check: 7 }));
    const rec = audits.find(a => a.op === 'view');
    t.ok('記録は件数だけ（by: human・via: remote-device・件数。会話の中身は残さない）', rec?.by === 'human' && rec.via === 'remote-device' && rec.count === 2 && !JSON.stringify(rec).includes('SECRET-BODY'), JSON.stringify(rec));
    t.ok('taskId の無い・形の違う読み出しは BAD_REQUEST', (await ask({ t: 'view', id: 'v2', taskId: '' })).code === 'BAD_REQUEST' && (await ask({ t: 'view', id: 'v3' })).code === 'BAD_REQUEST');
    permit = false;
    const off = await ask({ t: 'view', id: 'v4', taskId: 'ply-task-1' });
    t.ok('「AI からの依頼を受ける」がオフなら読めない（NOT_ALLOWED。deps.view は呼ばれない）', off.ok === false && off.code === 'NOT_ALLOWED' && calls.length === 1);
    const old = createAgentPort({ allowed: () => true, hostName: () => 'h', invoke: async () => ({}) });
    const sent2 = []; const h2 = {};
    old.attach({ kind: 'ws', destroyed: false, localDone: false, on: (n, f) => { h2[n] = f; }, accept: () => Promise.resolve(), send: m => { sent2.push(JSON.parse(m)); return Promise.resolve(); }, close: () => Promise.resolve(), reset() {} }, { id: 'dO', name: 'o', platform: 'desktop' });
    await sleep(10);
    h2.message(Buffer.from(JSON.stringify({ t: 'view', id: 'v5', taskId: 'x' })), true, () => {});
    await sleep(30);
    t.ok('読み出しを持たない口は ready に view が無く、読み出しは UNSUPPORTED', sent2.find(m => m.t === 'ready')?.view === false && sent2.find(m => m.t === 'viewed')?.code === 'UNSUPPORTED');
  }

  // ---- 追加指示の表示契約（web/task-instructions.mjs の INSTRUCTION_FIELDS）と受付位置の印の行の存続
  {
    const rec = { id: 'i1', at: 1700, state: 'delivered', text: 'ついでに', deliveryId: 'task-send-i1', nativeId: 'u9', anchor: { kind: 'uuid', v: 'u3' }, nextTurn: true, internal: 'x' };
    const v = viewInstructions([rec])[0];
    t.ok('viewInstructions は表示契約の項目だけを運ぶ（内部の項目は出さない）',
      Object.keys(v).every(k => INSTRUCTION_FIELDS.includes(k)) && v.id === 'i1' && v.deliveryId === 'task-send-i1' && v.nativeId === 'u9' && v.anchor?.v === 'u3' && v.nextTurn === true && v.internal === undefined, JSON.stringify(v));
    const local = instructionView(rec);
    t.ok('ローカル側の射影（delegation.instructions の uiHandler）も同じ形を作る', JSON.stringify(Object.keys(local).sort()) === JSON.stringify(Object.keys(v).sort()));
    // 受付位置の印の行（streamMessages が畳む taskInstructionId の行）は、絞り込み（trimViewMessage・枠だけになる frameMessage）を通っても落ちない
    const marker = trimViewMessage({ role: 'user', taskInstructionId: 'i1', text: 'ついでに', at: '2026-10-20T00:00:00.000Z' });
    t.ok('指示の受付位置の印（taskInstructionId の行）は絞り込みを通っても残る', marker?.taskInstructionId === 'i1');
    const framed = trimViewMessage({ role: 'user', taskInstructionId: 'i1', text: 'x'.repeat(200 * 1024), toolCalls: Array.from({ length: 80 }, (_, i) => ({ id: `c${i}`, name: 'Bash', input: { command: 'y'.repeat(60 * 1024) } })) });
    t.ok('大きすぎる発言を絞っても印は残る', framed?.taskInstructionId === 'i1');
  }

  // ---- ホストの読み出しの答え → 端末の joinHostView → injectTaskInstructions（受付位置への差し込み）の往復。
  // 現行同士と、旧ホスト（項目・marker 欠落）の 2 組で確かめる
  {
    const instructions = [{ id: 'i1', text: 'ついでに', at: 1000, state: 'delivered', deliveryId: 'task-send-i1', anchor: { kind: 'uuid', v: 'u-a' } }];
    const hostAll = [{ role: 'assistant', text: 'まず', uuid: 'u-a' }, ...streamMessages([
      { type: 'taskInstruction', instructionId: 'i1', text: 'ついでに', at: 1000 },
      { type: 'text.delta', text: 'つづき' }, { type: 'text.end' },
    ]).messages];
    const answer = viewAnswer(hostAll, null, { task: { taskId: 't' }, sessionId: 's', instructions: viewInstructions(instructions) });
    const held = joinHostView({ base: 0, messages: [], sigs: [] }, maskOutput(answer));
    const markerAt = held.messages.findIndex(m => m.taskInstructionId === 'i1');
    const merged = injectTaskInstructions(answer.instructions, held.messages);
    const insAt = merged.findIndex(m => m.role === 'instruction');
    t.ok('現行同士: view の印の行→joinHostView→差し込みで、指示の行が受付位置に出る（末尾固定ではない）',
      markerAt >= 0 && insAt === markerAt && merged.at(-1)?.role !== 'instruction', JSON.stringify({ markerAt, insAt, n: merged.length }));
    // 続きの読み出し（cursor）でも位置が保つ
    const again = viewAnswer(hostAll, viewCursor(answer.from, answer.messages), { task: { taskId: 't' }, sessionId: 's', instructions: viewInstructions(instructions) });
    const held2 = joinHostView(held, maskOutput(again));
    const merged2 = injectTaskInstructions(again.instructions, held2.messages);
    t.ok('cursor の続きの読み出しでも指示の行が受付位置に残る', merged2.findIndex(m => m.role === 'instruction') === held2.messages.findIndex(m => m.taskInstructionId === 'i1'), JSON.stringify({ full: again.full, n: held2.messages.length }));
    // 旧ホスト（0.30.1 前）: 指示は {id,at,state,text} のみ・発言に印の行は無い
    const oldIns = instructions.map(({ id, at, state, text }) => ({ id, at, state, text }));
    const oldMsgs = held.messages.filter(m => !m.taskInstructionId);
    const mergedOld = injectTaskInstructions(oldIns, oldMsgs);
    t.ok('旧ホストの形では delivered の指示は行を出さない（履歴の発言が引き継ぐ現行フォールバック）', mergedOld.every(m => m.role !== 'instruction') && mergedOld.length === oldMsgs.length);
    const mergedOldQ = injectTaskInstructions(oldIns.map(x => ({ ...x, state: 'queued' })), oldMsgs);
    t.ok('旧ホストの形では queued の指示は受付時刻の位置に挿入される', mergedOldQ.some(m => m.role === 'instruction'));
  }

  // ---- 口だけの部品（サーバーなし）: 頻度の上限
  {
    const sent = [];
    let stream;
    const mk = () => {
      const handlers = {};
      stream = { kind: 'ws', destroyed: false, localDone: false, on: (n, f) => { handlers[n] = f; }, accept: () => Promise.resolve(), send: m => { sent.push(JSON.parse(m)); return Promise.resolve(); }, close: () => Promise.resolve(), reset() {}, handlers };
      return stream;
    };
    const port = createAgentPort({ allowed: () => true, hostName: () => 'h', invoke: async () => ({ ok: 1 }), now: () => 1_000 });
    port.attach(mk(), { id: 'dX', name: 'x', platform: 'desktop' });
    await sleep(10);
    for (let i = 0; i < AGENT_LIMITS.perMinute + 3; i++) {
      stream.handlers.message(Buffer.from(JSON.stringify({ t: 'req', id: `a${i}`, op: 'send', args: { taskId: 'x', message: 'y' }, requester: requesterOf() })), true, () => {});
    }
    await sleep(50);
    const limited = sent.filter(m => m.t === 'res' && m.code === 'RATE_LIMITED').length;
    t.ok(`頻度の上限: delegate・send は 1 分に ${AGENT_LIMITS.perMinute} 件まで（超えた分は RATE_LIMITED）`, limited === 3 && sent.filter(m => m.t === 'res' && m.ok).length === AGENT_LIMITS.perMinute, `${limited}`);
  }

  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-remote-agent-')));
  const dataDir = path.join(scratch, 'data');
  const relay = createRelay({ enrollSecret: SECRET, trustProxy: false, logger: () => {} });
  const relayPort = (await relay.listen(0, '127.0.0.1')).port;
  const gates = await createFakeGates(scratch);
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake,pleiad-agent', ...gates.env }, dataDir, timeoutMs: 30_000 });
  const c = await open({ port: server.port, token: server.token });
  const cmd = (command, args = {}) => within(c.cmd(command, args), 15_000, `コマンド ${command}`);
  const devices = [], agents = [];
  const pair = async (name, platform) => {
    const offer = await cmd('remotePairingStart');
    const from = c.mark();
    const p = pairDevice({ payload: offer.payload, name, platform });
    const req = await c.waitFor(e => e.type === 'remotePairing' && e.phase === 'request', { from, ms: 10_000 });
    await cmd('remotePairingApprove', { id: req.request.id });
    const creds = await within(p.result, 15_000, 'ペアリングの結果');
    const d = await connectDevice(creds);
    devices.push(d);
    return { creds, d, id: creds.deviceId };
  };
  const agent = async dev => { const a = await within(openAgent(dev.d), 15_000, '/agent を開く'); if (a.accepted) agents.push(a); return a; };
  const hostRows = () => cmd('agentTasks');
  try {
    await cmd('setRemoteSettings', { relayUrl: `http://127.0.0.1:${relayPort}`, enrollSecret: SECRET, enabled: true, hostName: 'desk-test' });
    await c.waitFor(e => e.type === 'remoteStatus' && e.status.connection.state === 'connected', { from: 0, ms: 10_000 });
    const laptop = await pair('laptop', 'desktop');
    const phone = await pair('Pixel 9', 'android');

    // ---- 許可は「ほかの端末からの操作を許可する」の 1 つ。つないだデスクトップ版の端末は、AI からの依頼も受ける
    const list0 = (await cmd('remoteStatus')).devices;
    const lap0 = list0.find(d => d.id === laptop.id), pho0 = list0.find(d => d.id === phone.id);
    t.ok('端末の行に agent が出る: デスクトップ版は available（受ける）、スマホは available でない', lap0.agent.available === true && lap0.agent.enabled === true && pho0.agent.available === false && pho0.agent.enabled === false, JSON.stringify([lap0.agent, pho0.agent]));
    const a0 = await agent(laptop);
    t.ok('デスクトップ版の端末の口は、つないだだけで ready の allowed が true', a0.accepted && a0.ready.allowed === true && a0.ready.v === 1 && a0.ready.hostName === 'desk-test');
    const http = await laptop.d.get('/agent');
    t.ok('/agent を HTTP で取りに来ても、ローカルのサーバーへは通さない（RESET 3）', http.reset === 3, String(http.reset ?? http.status));
    const wsOther = await laptop.d.ws('/agent/x');
    t.ok('/agent の下のパスも通さない（/ws 以外の WebSocket は RESET 3）', wsOther.reset === 3, JSON.stringify(wsOther.reset ?? wsOther.status));
    const phoneAgent = await agent(phone);
    t.ok('スマホの端末の口の ready は allowed が false（スマホには AI が無い）', phoneAgent.ready.allowed === false);
    const denied0 = await phoneAgent.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:NO' });
    t.ok('スマホの端末からの依頼は NOT_ALLOWED で、タスクは作られない', denied0.ok === false && denied0.code === 'NOT_ALLOWED' && (await hostRows()).length === 0, JSON.stringify(denied0));

    const devFile = JSON.parse(await fs.readFile(path.join(dataDir, 'remote', 'devices.json'), 'utf8'));
    t.ok('devices.json に agentDelegation は書かない', devFile.devices.every(d => !('agentDelegation' in d)));

    // ---- 委譲・状態・完了
    const req1 = requesterOf('conv-A', { title: 'CI を緑にする' });
    const d1 = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:HELLO', title: 'ホストで挨拶', host: 'nested', remote: { evil: true } }, req1);
    t.ok('対応表明のない端末には旧番号とタスクの形が返る', d1.ok && /^ply-task-/.test(d1.result.task.taskId) && d1.result.task.requesterSessionId === 'conv-A', JSON.stringify(d1).slice(0, 200));
    const taskId = d1.result.task.taskId;
    const done1 = await a0.next(e => e.t === 'task' && e.task.taskId === taskId && e.task.status === 'completed', 15_000, '完了の便り');
    t.ok('完了すると task の便りで結果（最初のページ）が届く', done1.task.result === 'HELLO' && done1.task.resultLength === 5, JSON.stringify(done1.task).slice(0, 200));
    t.ok('承認モードは依頼元（都度確認）に合わせた', done1.task.mode === 'default');
    const wireKeys = Object.keys(done1.task), declared = new Set(REMOTE_TASK_FIELDS.map(f => f.wire));
    t.ok('task の便りの項目は REMOTE_TASK_FIELDS の wire と一致する（telemetry は走っているときだけの任意の項目）',
      wireKeys.every(k => declared.has(k)) && [...declared].every(k => k === 'telemetry' || wireKeys.includes(k)), wireKeys.sort().join());
    const rows1 = await hostRows();
    const row1 = rows1.find(r => r.taskId === taskId);
    t.ok('ホストの台帳の親は仮の ID（remote:<deviceId>:<端末の会話>）で、出どころ（requester）が残る',
      row1.parentSessionId === `remote:${laptop.id}:conv-A` && row1.requester?.deviceId === laptop.id && row1.requester?.sessionId === 'conv-A', JSON.stringify([row1.parentSessionId, row1.requester]));
    await sleep(300);
    const rows1b = await hostRows();
    t.ok('完了の通知は端末へ便りで届き（sent）、ホストの会話に新しいターンは始まらない', rows1b.find(r => r.taskId === taskId).notification === 'sent' && !(await cmd('listSessions')).some(s => s.title === 'CI を緑にする'));
    const sessions = await cmd('listSessions');
    const child = sessions.find(s => s.id === row1.sessionId);
    t.ok('子の会話に出どころ（delegation.remote）と、依頼元の承認モードが残る', child?.delegation?.remote?.deviceId === laptop.id && child.delegation.remote.title === 'CI を緑にする' && child.delegation.remote.mode?.autonomy === 'ask', JSON.stringify(child?.delegation));
    const st = await a0.call('status', { taskId }, req1);
    t.ok('status は同じ ID で結果と、写しの更新に使うタスクの形を返す', st.ok && st.result.result === 'HELLO' && st.result.task.status === 'completed');
    const stOther = await a0.call('status', { taskId }, requesterOf('conv-B'));
    t.ok('別の端末の会話の taskId は見えない（所有の判定は仮の親の ID で行う）', stOther.ok === false, JSON.stringify(stOther));
    const send1 = await a0.call('send', { taskId, message: 'echo:AGAIN' }, req1);
    t.ok('send で同じ子に追加の指示が届く（答えには受け付けた指示の記録が添える）', send1.ok && send1.result.instruction?.text === 'echo:AGAIN', JSON.stringify(send1.result?.instruction ?? send1));
    const done2 = await a0.next(e => e.t === 'task' && e.task.taskId === taskId && e.task.status === 'completed' && e.task.result === 'AGAIN', 15_000, '追加の指示の完了');
    t.ok('追加の指示の結果も便りで届く', Boolean(done2));
    const sendSettings = await a0.call('send', { taskId, message: 'x', model: 'fast' }, req1);
    t.ok('子の設定を替える send（backend・model・effort）は、初版ではホストのタスクに使えない', sendSettings.ok === false && sendSettings.code === 'UNSUPPORTED', JSON.stringify(sendSettings));
    const list1 = await a0.call('list', {}, req1);
    t.ok('list はその依頼元の会話のタスクだけを返す', list1.ok && list1.result.tasks.length === 1 && list1.result.tasks[0].taskId === taskId);
    // ---- 子にも許可のホスト（依頼元の会話の一覧）: 受けるホストの hostId が一覧に無ければ受けない・一覧の無い依頼は制限なし
    t.ok('一覧の無い依頼（古い端末）の便りは childHosts が null（一覧の制限なし）', done1.task.childHosts === null);
    // 同時数・頻度の上限の確かめに影響しないよう、別の端末の口で確かめる
    const lapCh = await pair('laptop-ch', 'desktop');
    const aCh = await agent(lapCh);
    const ownHostId = lapCh.creds.hostId;
    const rowsBefore = (await hostRows()).length;
    const chOther = await aCh.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:NO' }, { ...requesterOf('conv-CH'), childHosts: ['otherhostzzzzzzzzzzjpwmnbn'] });
    t.ok('依頼元の一覧にこのホストが無ければ NOT_ALLOWED で、子は作られない', chOther.ok === false && chOther.code === 'NOT_ALLOWED' && (await hostRows()).length === rowsBefore, JSON.stringify(chOther));
    const chEmpty = await aCh.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:NO' }, { ...requesterOf('conv-CH'), childHosts: [] });
    t.ok('空の一覧（どのホストにも任せない）でも NOT_ALLOWED', chEmpty.ok === false && chEmpty.code === 'NOT_ALLOWED' && (await hostRows()).length === rowsBefore, JSON.stringify(chEmpty));
    const chOk = await aCh.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:CH_OK', title: '一覧の内' }, { ...requesterOf('conv-CH'), supportsPleiadTaskIds: true, childHosts: [ownHostId, 'otherhostzzzzzzzzzzjpwmnbn'] });
    const chRow = chOk.ok ? (await hostRows()).find(r => r.taskId === chOk.result.task.taskId) : null;
    t.ok('対応表明ありならホストの台帳も新番号で、表明自体は残さない',
      /^pleiad-task-/.test(chRow?.taskId) && chRow.requester.supportsPleiadTaskIds === undefined);
    t.ok('一覧にこのホストが入っていれば受ける。一覧は便り・台帳の requester・子の会話に残る',
      chOk.ok && JSON.stringify(chOk.result.task.childHosts) === JSON.stringify([ownHostId, 'otherhostzzzzzzzzzzjpwmnbn']) && JSON.stringify(chRow?.requester?.childHosts) === JSON.stringify([ownHostId, 'otherhostzzzzzzzzzzjpwmnbn'])
        && JSON.stringify((await cmd('listSessions')).find(s => s.id === chRow?.sessionId)?.delegation?.remote?.childHosts) === JSON.stringify([ownHostId, 'otherhostzzzzzzzzzzjpwmnbn']), JSON.stringify(chOk).slice(0, 300));
    // 壊れた一覧（項目はあるが配列でない）は制限なしではなく「どこへも任せない」として断る
    const chBroken = await aCh.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:NO' }, { ...requesterOf('conv-CH'), childHosts: 'oops' });
    t.ok('壊れた一覧（配列でない）は制限なしと見なさず NOT_ALLOWED で、子は作られない', chBroken.ok === false && chBroken.code === 'NOT_ALLOWED', JSON.stringify(chBroken));
    // 走り出した子へも、依頼元が今送る一覧が届く: 子の一覧は共通部分へ狭めるだけで、広げない
    await aCh.next(e => e.t === 'task' && e.task.taskId === chOk.result.task.taskId && e.task.status === 'completed', 15_000, '一覧の内の子の完了');
    const chList = async () => (await cmd('listSessions')).find(s => s.id === chRow?.sessionId)?.delegation?.remote?.childHosts;
    const reqCh = (childHosts) => ({ ...requesterOf('conv-CH'), ...(childHosts ? { childHosts } : {}) });
    await aCh.call('status', { taskId: chOk.result.task.taskId }, reqCh(null));
    t.ok('一覧を載せない依頼（古い端末）は、子の一覧を変えない', JSON.stringify(await chList()) === JSON.stringify([ownHostId, 'otherhostzzzzzzzzzzjpwmnbn']));
    await aCh.call('status', { taskId: chOk.result.task.taskId }, reqCh([ownHostId, 'otherhostzzzzzzzzzzjpwmnbn', 'third-host']));
    t.ok('依頼元が広い一覧を送っても、子の一覧は広がらない', JSON.stringify(await chList()) === JSON.stringify([ownHostId, 'otherhostzzzzzzzzzzjpwmnbn']));
    const chNarrow = await aCh.call('status', { taskId: chOk.result.task.taskId }, reqCh([ownHostId]));
    t.ok('依頼元が狭めた一覧を送れば、走り出した子の一覧もその共通部分へ狭まる（status は通る）', chNarrow.ok && JSON.stringify(await chList()) === JSON.stringify([ownHostId]), JSON.stringify([chNarrow.ok, await chList()]));
    await aCh.call('status', { taskId: chOk.result.task.taskId }, reqCh([ownHostId, 'otherhostzzzzzzzzzzjpwmnbn']));
    t.ok('狭めた後に、もう一度広い一覧が届いても戻らない', JSON.stringify(await chList()) === JSON.stringify([ownHostId]));
    const chSendOut = await aCh.call('send', { taskId: chOk.result.task.taskId, message: 'echo:NO' }, reqCh(['otherhostzzzzzzzzzzjpwmnbn']));
    t.ok('終わった子を起こし直す send は、一覧にこのホストが無ければ NOT_ALLOWED', chSendOut.ok === false && chSendOut.code === 'NOT_ALLOWED', JSON.stringify(chSendOut));
    const chSendIn = await aCh.call('send', { taskId: chOk.result.task.taskId, message: 'echo:CH_AGAIN' }, reqCh([ownHostId]));
    t.ok('一覧にこのホストが入っていれば、終わった子も起こし直せる', chSendIn.ok && chSendIn.result.instruction?.text === 'echo:CH_AGAIN', JSON.stringify(chSendIn).slice(0, 200));
    // ---- 払う先（依頼元の会話の組織）: 子の会話をその組織の作業場所に置く。載せない古い端末・壊れた値は個人（組織へは置かない）
    {
      const lapBill = await pair('laptop-bill', 'desktop');
      const aBill = await agent(lapBill);
      const workspaceOf = async sessionId => {
        for (const end = Date.now() + 5000; Date.now() < end; await sleep(100)) {
          const db = openRaw(dbPath(dataDir), { readOnly: true });
          try {
            const row = conversationTable(db).loadAll()[sessionId];
            if (row) return row.info?.workspaceId ?? null;
          } finally { db.close(); }
        }
        return undefined;
      };
      const billCase = async (label, billing, end = 'completed') => {
        const r = await aBill.call('delegate', { kind: 'mechanical', backend: 'fake', task: `echo:${label}`, title: label },
          { ...requesterOf(`conv-${label}`), ...(billing === undefined ? {} : { billing }) });
        const row = r.ok ? (await hostRows()).find(x => x.taskId === r.result.task.taskId) : null;
        const done = r.ok ? await aBill.next(e => e.t === 'task' && e.task.taskId === r.result.task.taskId && e.task.status === end, 15_000, `${label} の子の終わり（${end}）`) : null;
        const listed = (await cmd('listSessions')).some(s => s.id === row?.sessionId);
        return { ok: r.ok, sessionId: row?.sessionId ?? null, workspaceId: row?.sessionId ? await workspaceOf(row.sessionId) : undefined, listed, error: done?.task?.error ?? null, raw: JSON.stringify(r).slice(0, 200) };
      };
      // このホストは org-x につないでいない（Plus にログインしていない）ので、子の会話は org-x に置かれるが動かない
      const org = await billCase('ORG', { workspaceId: 'org-x' }, 'failed');
      t.ok('組織の会話からの委譲: 子の会話はその組織の作業場所に置かれ、個人の一覧には出ない（その組織につないでいないホストでは、子は動かずに失敗で返る）',
        org.ok && org.workspaceId === 'org-x' && org.listed === false && /組織のワークスペースにつながっていません/.test(String(org.error)), JSON.stringify(org));
      const personal = await billCase('PERSONAL', { workspaceId: null });
      t.ok('個人の会話からの委譲（払う先 null）: 子の会話は個人', personal.ok && personal.workspaceId === null && personal.listed === true, JSON.stringify(personal));
      // 払う先を載せない古い端末の新しい委譲は、個人への誤請求を避けるため子を作る前に断る（端末の更新が要ると分かる文で）
      const rowsBeforeLegacy = (await hostRows()).length;
      const sessionsBeforeLegacy = (await cmd('listSessions')).length;
      const legacyRequester = { ...requesterOf('conv-LEGACY'), billing: undefined };
      const legacy = await aBill.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:LEGACY', title: 'LEGACY' }, legacyRequester);
      t.ok('払う先を載せない古い端末の委譲: 子を作る前に UPDATE_REQUIRED で断り、端末の更新が要ると分かる文を返す',
        legacy.ok === false && legacy.code === 'UPDATE_REQUIRED' && /更新/.test(String(legacy.error)), JSON.stringify(legacy));
      t.ok('断ったときはタスクも会話も作られない', (await hostRows()).length === rowsBeforeLegacy && (await cmd('listSessions')).length === sessionsBeforeLegacy);
      const legacyList = await aBill.call('list', {}, legacyRequester);
      t.ok('払う先を載せない古い端末でも、既存の子の操作（list）は断らない', legacyList.ok === true, JSON.stringify(legacyList).slice(0, 200));
      const broken = await billCase('BROKEN', 'oops');
      t.ok('壊れた払う先は組織へ置かない（受けて、子は個人。判定は払う先が分からないとして止まる）', broken.ok && broken.workspaceId === null, JSON.stringify(broken));
    }
    const sync1 = await (async () => { await a0.send({ t: 'sync', taskIds: [taskId] }); return a0.next(e => e.t === 'relays', 5000, 'sync の答え'); })();
    t.ok('sync でタスクの今の状態と、待っている中継する承認の一覧が返る', Boolean(sync1) && a0.events.filter(e => e.t === 'task' && e.task.taskId === taskId).length >= 3);

    // ---- 経過の読み出し: この端末が任せた子とその子孫だけ・続きは cursor から・孫の要約
    const v1 = await a0.view(taskId);
    t.ok('読み出し: 任せた子の発言（依頼と返答）・タスクの形・追加の指示が返る', v1.ok && v1.result.task.taskId === taskId && v1.result.sessionId === row1.sessionId && v1.result.messages.some(m => m.role === 'user')
      && v1.result.messages.some(m => m.role === 'assistant' && /AGAIN/.test(m.text)) && v1.result.full === true && v1.result.total === v1.result.from + v1.result.messages.length, JSON.stringify(v1).slice(0, 400));
    t.ok('読み出しの task は子孫の要約と同じ形（結果・作業場所は運ばない）。利用者の発言の総数と省いた子孫の件数も返す', v1.result.task.result === undefined && v1.result.task.cwd === undefined && v1.result.task.worktree === undefined
      && v1.result.task.parentTaskId === null && v1.result.task.rawStatus === 'completed' && v1.result.userCount === 2 && v1.result.descendantsOmitted === 0, JSON.stringify(v1.result.task));
    const cur1 = viewCursor(v1.result.from, v1.result.messages);
    const v1b = await a0.view(taskId, cur1);
    t.ok('cursor を付けた読み出しは続きだけ（変わっていなければ末尾の数発言）', v1b.ok && v1b.result.full === false && v1b.result.from === (cur1?.from ?? v1b.result.from) && v1b.result.messages.length <= VIEW_LIMITS.resend + 1, JSON.stringify([v1b.result?.full, v1b.result?.from, v1b.result?.messages?.length]));
    const v404 = await a0.view('ply-task-nope');
    t.ok('任せていない（知らない）タスクは読めない（NOT_FOUND）', v404.ok === false && v404.code === 'NOT_FOUND');
    const viaReq = await a0.call('view', { taskId }, req1);
    t.ok('読み出しは AI の依頼（req）では呼べない（BAD_REQUEST）', viaReq.ok === false && viaReq.code === 'BAD_REQUEST');
    const grandTask = 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'fake', task: 'echo:GRANDCHILD', title: '孫の作業' } });
    const mid = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: grandTask, title: '子の作業' }, requesterOf('conv-G'));
    const midId = mid.result.task.taskId;
    const withGrand = await within((async () => { for (;;) { const v = await a0.view(midId); if (v.ok && v.result.descendants.length && v.result.descendants.every(d => d.rawStatus === 'completed')) return v; await sleep(150); } })(), 20_000, '孫の完了');
    const grand = withGrand.result.descendants[0];
    t.ok('子がホストで任せた孫が、子孫の要約（題・状態・親・深さの元）で返る（依頼文・結果は載せない）', grand.title === '孫の作業' && grand.parentTaskId === midId && grand.rawStatus === 'completed' && grand.result === undefined && grand.task === undefined, JSON.stringify(grand));
    const gv = await a0.view(grand.taskId);
    t.ok('孫の経過も、同じ口・同じ範囲（この端末が任せた木の中）で読める', gv.ok && gv.result.messages.some(m => m.role === 'assistant' && /GRANDCHILD/.test(m.text)), JSON.stringify(gv).slice(0, 300));
    t.ok('孫の読み出しの task は孫自身の要約（親・状態。端末の一覧の孫の行を置き換える）', gv.result.task.taskId === grand.taskId && gv.result.task.parentTaskId === midId && gv.result.task.rawStatus === 'completed' && gv.result.task.title === '孫の作業', JSON.stringify(gv.result.task));

    // ---- 秘密の値: 端末へ出る便りは伏せる。切ってから送る所（題・指示・ツールの入力・結果のページ）でも前半を残さない（値は架空）
    {
      const TOKEN = 'tok-remote-' + 'Q'.repeat(28);
      await cmd('invoke', { op: 'secrets.save', args: { kind: 'secret', label: 'REMOTE_TOKEN', value: TOKEN, env: { name: 'REMOTE_TOKEN', scope: 'all' } } });
      // 切る所（max 字目）の 10 字手前から値を始める
      const straddle = (max, fill) => `${fill.repeat(max - 10)}${TOKEN} end`;
      const a = aCh;   // ペアリングは回数の上限があるので、つないである口を使う
      const req = requesterOf('conv-SEC');
      const steps = [
        { tool: 'Bash', input: { command: straddle(VIEW_LIMITS.field, 'c') }, result: `got ${TOKEN}`, ms: 1 },
        { tool: 'Write', input: { path: 'a.txt', content: `key=${TOKEN}` }, ask: true, result: 'ok', ms: 1 },
        { text: straddle(RESULT_PAGE, 'r') },
      ];
      const made = await a.call('delegate', { kind: 'mechanical', backend: 'fake', title: straddle(40, 't'), task: `steps:${JSON.stringify({ steps })}` }, req);
      const id = made.result.task.taskId;
      const relay = (await a.next(e => e.t === 'relay' && e.relay.taskId === id, 15_000, '秘密の値を含む承認の中継')).relay;
      await a.send({ t: 'answer', id: relay.id, receipt: relay.receipt, allow: true });
      const answered = await a.next(e => e.t === 'answered' && e.id === relay.id, 10_000, '答えの受領');
      t.ok('伏せた形で中継した承認にも答えられる（照合は元の中身）', relay.input.content === 'key=***' && answered.ok === true, JSON.stringify([relay.input, answered]));
      await a.next(e => e.t === 'task' && e.task.taskId === id && e.task.status === 'completed', 90_000, '秘密の値を扱う子の完了');   // 偽のエージェントは 16,000 字を少しずつ流す
      const pages = [await a.call('status', { taskId: id }, req)];
      while (pages.at(-1).result?.nextOffset != null && pages.length < 4) pages.push(await a.call('status', { taskId: id, offset: pages.at(-1).result.nextOffset }, req));
      const sent = await a.call('send', { taskId: id, message: `echo:${straddle(VIEW_LIMITS.instruction - 'echo:'.length, 'i')}` }, req);
      await a.next(e => e.t === 'task' && e.task.taskId === id && e.task.status === 'completed' && e.task.result.startsWith('iii'), 60_000, '追加の指示の完了');
      const s1 = await a.view(id);
      const cursor = viewCursor(s1.result.from, s1.result.messages);
      const s2 = await a.view(id, cursor);
      const wire = { made, events: a.events, pages, sent, s1, s2 };
      const leaked = Object.entries(wire).filter(([, v]) => { const s = JSON.stringify(v); return s.includes(TOKEN.slice(0, 8)) || s.includes(TOKEN.slice(-8)); }).map(([k, v]) => {
        const s = JSON.stringify(v), at = Math.max(s.indexOf(TOKEN.slice(0, 8)), s.indexOf(TOKEN.slice(-8)));
        return `${k}: ${s.slice(Math.max(0, at - 30), at + 30)}`;
      });
      t.ok('任せた子のツールの入力と結果・本文・結果の報告・追加の指示・題に秘密の値があっても、端末へ届く便りに値も切れ目の前半も出ない',
        JSON.stringify(wire).includes('***') && leaked.length === 0, leaked.join(' / '));
      t.ok('伏せた発言が照合の位置に来ても、2 回目の読み出しは続きだけ', s1.ok && s2.ok && cursor && JSON.stringify(s1.result.messages[cursor.from - 1 - s1.result.from]).includes('***') && s2.result.full === false,
        JSON.stringify([cursor, s1.result?.messages?.length, s2.result?.full, s2.result?.from]));
    }

    // ---- 読み取り・計画モードの依頼元・引き上げ
    const ro = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:NO' }, requesterOf('conv-RO', { scope: 'readonly' }));
    t.ok('読み取り・計画モードの依頼元からは委譲できない（READ_ONLY_MODE）', ro.ok === false && ro.code === 'READ_ONLY_MODE', JSON.stringify(ro));
    const before = (await hostRows()).length;
    const esc = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:ESC' }, requesterOf('conv-E', { autonomy: 'never' }));
    t.ok('引き上げが要るときは子を作らず、計画（鍵・委譲先・モード）を返す', esc.ok && esc.result.plan?.key && esc.result.plan.modeId === 'auto' && (await hostRows()).length === before, JSON.stringify(esc));
    const bad = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:ESC', confirm: 'wrong' }, requesterOf('conv-E', { autonomy: 'never' }));
    t.ok('違う鍵では確定せず、計画を返し直す', bad.ok && bad.result.plan?.key === esc.result.plan.key && (await hostRows()).length === before);
    const ok2 = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:ESC', confirm: esc.result.plan.key }, requesterOf('conv-E', { autonomy: 'never' }));
    t.ok('同じ鍵で確定すると子が作られ、モードは計画のもの', ok2.ok && ok2.result.task?.mode === 'auto', JSON.stringify(ok2).slice(0, 200));
    const noKind = await a0.call('delegate', { task: 'echo:X', backend: 'fake' }, req1);
    t.ok('kind が無いなど、手元と同じ検査はホストでも効く', noKind.ok === false);
    const garbage = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'echo:G', cwd: path.join(scratch, 'no-such-dir') }, req1);
    t.ok('作業場所はホストのパスで解釈する（無いフォルダーは断る）', garbage.ok === false, JSON.stringify(garbage).slice(0, 160));

    // ---- 口の頑丈さ
    await a0.send({ t: 'req' }); await a0.raw.send('not json', { text: true }); await a0.send({ t: 'nonsense' }); await a0.send({ t: 'req', id: 'z', op: 'shell', args: {}, requester: requesterOf() });
    await a0.send({ t: 'ping' });
    t.ok('形の違う便り・知らない種類・委譲の 6 つ以外の操作は無視して、口は生きている（ping に pong）', Boolean(await a0.next(e => e.t === 'pong', 5000, 'pong')));
    const op = await a0.call('shell', { command: 'x' });
    t.ok('委譲の 6 つ以外の操作（invoke の汎用の道）は BAD_REQUEST', op.ok === false && op.code === 'BAD_REQUEST');

    // ---- 上限: 動いているタスクは 8 件まで
    // 前の段のタスク（引き上げの確定で作った子・孫を任せた子の木）が動いている間は、その分も枠を使う。遅い環境で残っていると、8 件の途中で上限に当たったり、over が通ったりするので、0 になるのを待ってから始める
    await within((async () => { for (;;) { if ((await cmd('remoteStatus')).devices.find(d => d.id === laptop.id).agent.active === 0) return; await sleep(50); } })(), 30_000, '前の段のタスクが終わる');
    const slowIds = [];
    for (let i = 0; i < AGENT_LIMITS.active; i++) {
      const r = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'slow' }, requesterOf('conv-S'));
      if (r.ok && r.result.task) slowIds.push(r.result.task.taskId);
    }
    t.ok(`動いているタスクは ${AGENT_LIMITS.active} 件まで（その分は通る）`, slowIds.length === AGENT_LIMITS.active, String(slowIds.length));
    const stats = (await cmd('remoteStatus')).devices.find(d => d.id === laptop.id).agent;
    t.ok('端末の行に任された作業の数が出る', stats.active >= slowIds.length, JSON.stringify(stats));
    const over = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'slow' }, requesterOf('conv-S'));
    t.ok('上限を超えると TOO_MANY_TASKS', over.ok === false && over.code === 'TOO_MANY_TASKS', JSON.stringify(over));
    for (const taskId of slowIds) await a0.call('cancel', { taskId }, requesterOf('conv-S'));
    await within((async () => { for (;;) { const rows = await hostRows(); if (rows.filter(r => r.parentSessionId?.startsWith(`remote:${laptop.id}:`)).every(r => !['queued', 'running', 'cancelling'].includes(r.status))) return; await sleep(100); } })(), 20_000, 'すべて止める');
    t.ok('全件の取り消し後は動いている作業がない', (await cmd('remoteStatus')).devices.find(d => d.id === laptop.id).agent.active === 0);
    const cancelLive = await a0.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'slow' }, requesterOf('conv-C'));
    const cancelId = cancelLive.result.task.taskId;
    await a0.next(e => e.t === 'task' && e.task.taskId === cancelId && e.task.status === 'running', 15_000, '実行中');
    const cx = await a0.call('cancel', { taskId: cancelId }, requesterOf('conv-C'));
    t.ok('cancel でホストのタスクが止まり、状態が便りで届く', cx.ok && Boolean(await a0.next(e => e.t === 'task' && e.task.taskId === cancelId && e.task.status === 'cancelled', 15_000, '取り消しの便り')));

    // ---- 承認の中継と人の答え（別の端末 desk2 で。laptop は頻度の上限に近い）
    const desk2 = await pair('desk2', 'desktop');
    const ax = await agent(desk2);
    const otherView = await ax.view(taskId);
    t.ok('別の端末が任せた子（laptop のタスク）は、許可のある端末でも読めない（NOT_FOUND）', otherView.ok === false && otherView.code === 'NOT_FOUND', JSON.stringify(otherView));
    const otherGrand = await ax.view(grand.taskId);
    t.ok('別の端末が任せた子の孫も読めない', otherGrand.ok === false && otherGrand.code === 'NOT_FOUND');
    // ---- 端末の AI から任された鎖に、深さの上限・host の禁止は無い（2026-10-09 に外した。手元の委譲と同じ。laptop は頻度の上限に近いので desk2 で）
    let deepTask = 'echo:DEEP';
    for (let i = 0; i < 5; i++) deepTask = 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'fake', title: '深い孫', task: deepTask } });
    const deepRoot = await ax.call('delegate', { kind: 'mechanical', backend: 'fake', task: deepTask, title: '深い根' }, requesterOf('conv-D'));
    const deepRows = await within((async () => { for (;;) { const rows = (await hostRows()).filter(r => r.title === '深い根' || r.title === '深い孫'); if (rows.length === 6 && rows.every(r => r.status === 'completed')) return rows; await sleep(150); } })(), 30_000, '深い鎖の完了');
    t.ok('端末の AI から任された鎖は、4 階層を超えて 6 階層まで委譲できる（深さの上限が無い）', deepRoot.ok && Math.max(...deepRows.map(r => r.depth)) === 6 && deepRows.some(r => r.result === 'DEEP'), JSON.stringify(deepRows.map(r => [r.title, r.depth, r.status, String(r.result).slice(0, 60)])));
    const hostTask = 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: { kind: 'mechanical', backend: 'fake', title: '先のホスト', task: 'echo:X', host: 'otherhostzzzzzzzzzzjpwmnbn' } });
    const hostRoot = await ax.call('delegate', { kind: 'mechanical', backend: 'fake', task: hostTask, title: 'host 指定の根' }, requesterOf('conv-H'));
    const hostRow = await within((async () => { for (;;) { const r = (await hostRows()).find(x => x.title === 'host 指定の根'); if (r && r.status === 'completed') return r; await sleep(150); } })(), 20_000, 'host 指定の根の完了');
    t.ok('任された会話からの host の指定は、「任された会話からは任せられない」で断られない（この PC には任せる口が無いので、その理由で断られる）', hostRoot.ok && !/任された会話|handed over/.test(hostRow.result) && /任せる口を持っていません|no way to hand work to a host/.test(hostRow.result), String(hostRow.result).slice(0, 200));

    const reqP = requesterOf('conv-P', { title: '承認を試す会話' });
    const ask1 = await ax.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'ask' }, reqP);
    const askTask = ask1.result.task.taskId;
    const relayEv = await ax.next(e => e.t === 'relay' && e.relay.taskId === askTask, 15_000, '中継する承認');
    const relay1 = relayEv.relay;
    t.ok('子の承認が依頼元へ中継される（承認の ID・受領証・道具・入力。常に許可は出さない）',
      relay1.toolName === 'fake_write' && relay1.canAlways === false && /^[0-9a-f]{64}$/.test(relay1.receipt) && relay1.requesterSessionId === 'conv-P' && relay1.input?.path === 'a.txt', JSON.stringify(relay1).slice(0, 220));
    const waitingEv = await ax.next(e => e.t === 'task' && e.task.taskId === askTask && e.task.status === 'waiting', 10_000, '承認待ちの便り');
    t.ok('承認待ちの間、タスクの状態は waiting', Boolean(waitingEv));
    const childP = waitingEv.task.sessionId;
    const hostCard = await c.waitFor(e => e.type === 'permission' && e.toolName === 'fake_write' && e.sessionId === childP, { from: 0, ms: 10_000 }).catch(() => null);
    t.ok('ホストの画面にも子の会話のカードが出る（常に許可も今どおり）', Boolean(hostCard) && hostCard.canAlways === true);
    t.ok('端末の行の「承認待ち」の数が増える', (await cmd('remoteStatus')).devices.find(d => d.id === desk2.id).agent.waiting === 1);
    // 受領証が違う・別の ID・別の端末は答えられない
    await ax.send({ t: 'answer', id: relay1.id, receipt: 'f'.repeat(64), allow: true });
    const mismatch = await ax.fresh(e => e.t === 'answered' && e.id === relay1.id, 5000, '受領証の違う答え');
    t.ok('受領証が違う答えは捨てる（RECEIPT_MISMATCH）。承認は待ち続ける', mismatch.ok === false && mismatch.code === 'RECEIPT_MISMATCH' && c.waitingCards.some(p => p.id === hostCard.id));
    await ax.send({ t: 'answer', id: 'no-such-relay', receipt: relay1.receipt, allow: true });
    t.ok('知らない承認の ID への答えは捨てる（NOT_FOUND）', (await ax.fresh(e => e.t === 'answered' && e.id === 'no-such-relay', 5000, '知らない ID')).code === 'NOT_FOUND');
    t.ok('別の端末（laptop）には中継されない', (await a0.none(e => e.t === 'relay' && e.relay.id === relay1.id)) === true);
    await a0.send({ t: 'answer', id: relay1.id, receipt: relay1.receipt, allow: true });
    t.ok('別の端末が承認の ID と受領証を知っていても答えられない（NOT_FOUND）', (await a0.fresh(e => e.t === 'answered' && e.id === relay1.id, 5000, '別の端末の答え')).code === 'NOT_FOUND');
    t.ok('それでも承認は待ち続ける', c.waitingCards.some(p => p.id === hostCard.id));
    // 2 本目の口には、待っている承認が snapshot で届く
    const ax2 = await agent(desk2);
    t.ok('つなぎ直した口（2 本目）には、待っている承認が relays で届く', Boolean(await ax2.next(e => e.t === 'relays' && e.relays.some(r => r.id === relay1.id), 5000, '中継の snapshot')));
    // 正しい答え（許可）
    await ax.send({ t: 'answer', id: relay1.id, receipt: relay1.receipt, allow: true });
    const answered = await ax.fresh(e => e.t === 'answered' && e.id === relay1.id, 10_000, '答えの受領');
    const ended = await ax.next(e => e.t === 'relayEnd' && e.id === relay1.id, 5000, '決着');
    t.ok('正しい受領証の答えは受け取られ、決着が端末の側（device）として流れる', answered.ok === true && ended.by === 'device' && ended.allow === true, JSON.stringify([answered, ended]));
    const askDone = await ax.next(e => e.t === 'task' && e.task.taskId === askTask && e.task.status === 'completed', 15_000, '承認後の完了');
    t.ok('許可はホストの子の承認として効き、子が続きを走らせる（許可された）', askDone.task.result === '許可された', askDone.task.result);
    t.ok('2 本目の口にも決着が届く', Boolean(await ax2.next(e => e.t === 'relayEnd' && e.id === relay1.id, 5000, '2 本目の決着')));
    await ax.send({ t: 'answer', id: relay1.id, receipt: relay1.receipt, allow: false });
    t.ok('同じ承認への 2 回目の答えは受けない（1 回だけ）', (await ax.fresh(e => e.t === 'answered' && e.id === relay1.id, 5000, '2 回目')).code === 'NOT_FOUND');
    const hist = (await cmd('sessionChanges', { sessionId: childP })).changes;
    t.ok('人の答えは「human・via: remote-device・端末」で子の会話の記録に残る', hist.some(h => h.by === 'human' && h.via === 'remote-device' && h.byDevice === desk2.id && h.to === 'permission.answer'), JSON.stringify(hist));
    t.ok('委譲は「agent・via: remote・端末」で子の会話の記録に残る', hist.some(h => h.by === 'agent' && h.via === 'remote' && h.byDevice === desk2.id && h.to === 'delegation.delegate'), JSON.stringify(hist));

    // ホストで先に答える
    const ask2 = await ax.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'ask' }, reqP);
    const ask2Id = ask2.result.task.taskId;
    const relay2 = (await ax.next(e => e.t === 'relay' && e.relay.taskId === ask2Id, 15_000, '2 件目の中継')).relay;
    const child2 = (await hostRows()).find(r => r.taskId === ask2Id).sessionId;
    const card2 = await within((async () => { for (;;) { const p = c.waitingCards.find(x => x.sessionId === child2 && !x.relay); if (p) return p; await sleep(50); } })(), 10_000, 'ホストの承認カード');
    await cmd('resolvePermission', { id: card2.id, allow: false });
    const end2 = await ax.next(e => e.t === 'relayEnd' && e.id === relay2.id, 10_000, 'ホストで答えた決着');
    t.ok('ホストの画面で先に答えると、端末へ relayEnd（by: host・allow）が流れる', end2.by === 'host' && end2.allow === false, JSON.stringify(end2));
    await ax.send({ t: 'answer', id: relay2.id, receipt: relay2.receipt, allow: true });
    t.ok('決着した後の端末の答えは受けない', (await ax.fresh(e => e.t === 'answered' && e.id === relay2.id, 5000, '決着後の答え')).ok === false);

    // 質問のカードは中継しない（ホストの子の会話のカードにだけ出る）
    const q = await ax.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'question' }, reqP);
    const qId = q.result.task.taskId;
    await ax.next(e => e.t === 'task' && e.task.taskId === qId && e.task.status === 'waiting', 15_000, '質問の待ち');
    t.ok('子の質問のカード（kind: question）は端末へ中継しない', (await ax.none(e => e.t === 'relay' && e.relay.taskId === qId)) === true);
    await ax.call('cancel', { taskId: qId }, reqP);

    // 裏待ちの子の telemetry に、裏の出力の大きさと最後に伸びてからの分が乗る。出力ファイルのパスは線を越えない
    const bgOutput = path.join(scratch, 'remote-bg.output');
    await fs.writeFile(bgOutput, 'running 1/40\n');
    const bg = await ax.call('delegate', { kind: 'mechanical', backend: 'fake', task: `bg-shell gate:remote-bg output:${bgOutput} 子の報告: 裏で流している` }, reqP);
    const bgId = bg.result.task.taskId;
    const bgTask = await within((async () => { for (;;) { const s = await ax.call('status', { taskId: bgId }, reqP); if (s.result?.task?.telemetry?.background) return s.result.task; await sleep(100); } })(), 15_000, '裏待ちの telemetry');
    t.ok('裏待ちの telemetry の background.tasks[].output に、出力の大きさと最後に伸びてからの分が乗る',
      bgTask.telemetry.background.tasks[0]?.output?.bytes === 13 && bgTask.telemetry.background.tasks[0].output.quietMinutes === 0, JSON.stringify(bgTask.telemetry.background));
    t.ok('出力ファイルのパスは端末へ送らない', !JSON.stringify(bgTask).includes('remote-bg.output') && !('outputFile' in bgTask.telemetry.background.tasks[0]));
    await gates.open('remote-bg');
    await ax.next(e => e.t === 'task' && e.task.taskId === bgId && e.task.status === 'completed', 15_000, '裏待ちの子の完了');

    // AI の無い端末（スマホ）は、承認の ID と受領証を知っていても答えられない
    const ask3 = await ax.call('delegate', { kind: 'mechanical', backend: 'fake', task: 'ask' }, reqP);
    const ask3Id = ask3.result.task.taskId;
    const relay3 = (await ax.next(e => e.t === 'relay' && e.relay.taskId === ask3Id, 15_000, '3 件目の中継')).relay;
    t.ok('スマホの端末からは読み出せない（NOT_ALLOWED）', (await phoneAgent.view(ask3Id)).code === 'NOT_ALLOWED');
    await phoneAgent.send({ t: 'answer', id: relay3.id, receipt: relay3.receipt, allow: true });
    t.ok('スマホの端末の答えは受けない', (await phoneAgent.fresh(e => e.t === 'answered' && e.id === relay3.id, 5000, 'スマホの答え')).ok === false);

    const delegatedToAgent = await ax.call('delegate', { kind: 'mechanical', backend: 'pleiad-agent', task: 'Remote fixture' }, reqP);
    t.ok('ペアリング先の PC でも Pleiad Agent は指定できない', !delegatedToAgent.ok);

    // ---- 取り消し: 任された作業も止まり、口は閉じる
    const aRev = ax;
    await cmd('remoteRevoke', { id: desk2.id });
    await within((async () => { for (;;) { const rows = (await hostRows()).filter(r => r.parentSessionId?.startsWith(`remote:${desk2.id}:`)); if (rows.every(r => !['queued', 'running', 'cancelling'].includes(r.status))) return; await sleep(100); } })(), 20_000, '取り消しで止まる');
    t.ok('端末を取り消すと、任された作業もすべて止まる', (await hostRows()).filter(r => r.parentSessionId?.startsWith(`remote:${desk2.id}:`)).every(r => !['queued', 'running', 'cancelling'].includes(r.status)));
    t.ok('取り消すと口も閉じる', Boolean(await Promise.race([aRev.closed, sleep(5000).then(() => null)])));
  } finally {
    for (const a of agents) { try { a.close(); } catch {} }
    for (const d of devices) { try { d.close(); } catch {} }
    c.close();
    await within(server.stop(), 15_000, 'サーバーの停止').catch(e => t.note(e.message));
    await within(relay.close(), 5000, '中継の停止').catch(e => t.note(e.message));
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
