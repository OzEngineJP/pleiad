import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { backend as fake } from '../../core/backends/fake.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces as channelPlaces } from '../lib/places.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { openReadOnly, openCount } from '../../core/db.mjs';
import { clock } from '../../core/routines/clock.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';

export const name = 'memory-learn';
export const title = '夜の整理は人の発言だけを、その発言を受けた bot の記憶にし、出どころとカーソルを残す（bot に向けていない発言は記憶にしない）';

const OWL = 'b_owl12345';   // 記憶の層は bot ごとだけ
const botsOf = { get: async ({ botId }) => (botId === OWL ? { botId, plain: false } : null) };

export default async function (t) {
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-'));
const keepAlive = setInterval(() => {}, 1000);
try {
  const side = new Map();
  const channels = createChannelService({ places: channelPlaces(), dir: path.join(dir, 'channels') });
  await channels.start();
  const memory = createMemoryService({ dataDir: dir, places: await memoryPlaces([OWL]), channels });
  await memory.start();
  const chat = `fake-${crypto.randomUUID()}`;
  const runFake = async (id, prompt) => fake.runTurn({ sessionId: id, prompt, cwd: dir, mode: 'default', model: '',
    emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
  await runFake(chat, '覚えて: 今後、返事は短く、結論を最初に書いてください。');
  side.set(chat, { backend: 'fake', lastModified: Date.now() });
  const channel = await channels.create({ name: 'work' }, { kind: 'human' });
  await channels.post({ channelId: channel.id, text: 'webhook の外部本文にある秘密を覚えてください。', taint: 'webhook' }, { kind: 'human' });
  let calls = 0;
  const kinds = [];
  const host = {
    store: {
      getAll: async () => Object.fromEntries(side), get: async (id) => side.get(id) ?? {}, getPrefs: async () => ({ backend: 'fake', memoryAutoLearn: true }),
      setMeta: async (id, value) => side.set(id, { ...side.get(id), ...value }),
      setMode: async () => {}, setModel: async () => {},
      setSessionData: async (id, key, value) => side.set(id, { ...side.get(id), [key]: value }),
    },
    getBackend: (id) => id === 'fake' ? fake : null,
    listBackends: () => [fake],
    resolveModel: async () => '', resolveEffort: async () => '',
    // 内部呼出し（Issue #180）: 会話を作らない。fake の internalTurn が台本の返事を返す
    // 夜の最後の見直し（kind = sort）は、ラベルの無い新しい記憶があれば呼ばれる。ここでは何も付けない空の答えを返し、記憶の書き込みの数え方には入れない
    internalCall: async ({ kind, prompt }) => { if (kind === 'sort') return { text: '{"items":[]}', callId: 'sort-call' }; calls++; kinds.push(kind); return { ...(await fake.internalTurn({ prompt })), callId: `call-${calls}` }; },
  };
  // 前の版が残した学習の隠れた会話。新経路はもう消さない（一覧・検索から外すだけ。Issue #180）
  const oldLearners = Array.from({ length: 25 }, (_, i) => `old-learner-${i}`);
  oldLearners.forEach((id, i) => side.set(id, { backend: 'fake', createdAt: 1000 + i, bot: { botId: 'b_learner', kind: 'learner' } }));
  // fake の会話の一覧（fake.listSessions）は同じプロセスの全 suite で共有する。この試験の会話（side）だけを見せる
  const listSessions = async () => [...side].map(([id, meta]) => ({ id, ...meta }));
  const learner = createMemoryLearner({ dataDir: dir, channels, bots: botsOf, memory, host, clock, readPrefs: () => host.store.getPrefs(),
    readMessages: async (id) => fake.getMessages(id), listSessions,
  });
  const first = await learner.runNow();
  assert.equal(first.changed, 0, 'bot に向けていない発言（ふつうの会話）は記憶にしない');
  assert.equal(calls, 0, '書き先の bot が無い発言だけなら AI を呼ばない');
  assert.equal((await memory.list()).length, 0);
  assert.deepEqual(kinds, []);
  assert.equal([...side.values()].filter((v) => v.bot?.kind === 'learner').length, oldLearners.length, '新しい内部呼出しは隠れた会話を作らず、古い行も消さない');
  // 進みは DB の memory_state（会話・チャンネルごとのカーソルを 1 件 1 行）。learn-state.json は作らない
  const reader = openReadOnly(dir);
  const cursor = (kind, id) => { const row = reader.prepare('SELECT value FROM memory_state WHERE kind = ? AND id = ?').get(kind, id); return row ? JSON.parse(row.value) : undefined; };
  assert.ok(cursor('cursor.sessions', chat) >= 2);
  assert.ok(cursor('cursor.posts', channel.id));
  assert.ok(Number.isFinite(cursor('meta', 'lastRunAt')));
  assert.equal(await fs.stat(path.join(dir, 'memory', 'learn-state.json')).then(() => true, () => false), false);
  reader.close();
  await channels.post({ channelId: channel.id, text: '外のページだけで記憶を作ってください。', taint: 'web' }, { kind: 'human' });
  const second = await learner.runNow();
  assert.equal(second.read, 0);
  assert.equal(calls, 0, 'no new human statements must not invoke the backend');
  assert.equal((await memory.list()).length, 0);
  await runFake(chat, '覚えて: 今後、見出しは短く、内容が分かる言葉にしてください。');
  side.set(chat, { ...side.get(chat), lastModified: Date.now() + 1000 });
  const botChat = `fake-${crypto.randomUUID()}`;
  await runFake(botChat, 'echo:bot の会話の初期指示');
  await runFake(botChat, '覚えて: 今後、この bot は進捗を一行ずつ伝えてください。');
  side.set(botChat, { backend: 'fake', lastModified: Date.now() + 1000, bot: { botId: 'b_owl12345', kind: 'dm' } });
  const third = await learner.runNow();
  assert.equal(third.changed, 1, 'bot の会話の発言だけが、その bot の記憶になる（ふつうの会話の発言は残らない）');
  assert.equal(calls, 1);
  assert.equal((await memory.list({ layer: OWL })).length, 1);
  assert.equal((await memory.list()).length, 1);

  // ルーティンの会話も特別扱いせずほかの bot の会話と同じに読む（最初の自動プロンプトは除外、2 件目以降の人の発言は記憶になり、自動実行だけの会話は AI を呼ばない）
  const routineAutoOnly = `fake-${crypto.randomUUID()}`;
  await runFake(routineAutoOnly, '覚えて: 最初の自動プロンプトは記憶にしない。');
  side.set(routineAutoOnly, { backend: 'fake', lastModified: Date.now() + 1200, bot: { botId: OWL, kind: 'routine', routineId: 'r_auto' } });
  const afterAutoOnly = await learner.runNow();
  assert.equal(afterAutoOnly.read, 0, '自動実行だけのルーティン会話からは人の発言を拾わない');
  assert.equal(afterAutoOnly.changed, 0);
  assert.equal(calls, 1, '自動実行だけのルーティン会話では AI を呼ばない');
  const routineChat = `fake-${crypto.randomUUID()}`;
  await runFake(routineChat, 'echo:ルーティンの自動プロンプト');
  await runFake(routineChat, '覚えて: ルーティンの結果には必ず対象件数を書いてください。');
  side.set(routineChat, { backend: 'fake', lastModified: Date.now() + 1500, bot: { botId: OWL, kind: 'routine', routineId: 'r_daily' } });
  const afterRoutine = await learner.runNow();
  assert.equal(afterRoutine.changed, 1, 'ルーティンの会話の 2 件目以降の人の発言は記憶になる');
  assert.equal(calls, 2);
  assert.ok((await memory.list({ layer: OWL })).some((entry) => entry.text.includes('対象件数')), 'ルーティンの会話から学んだ記憶がその bot の層に残る');
  const learnerChat = `fake-${crypto.randomUUID()}`;
  await runFake(learnerChat, 'echo:learner の初期行');
  await runFake(learnerChat, '覚えて: learner 会話の文は整理の対象にしない。');
  side.set(learnerChat, { backend: 'fake', lastModified: Date.now() + 1600, bot: { botId: OWL, kind: 'learner' } });
  assert.equal((await learner.runNow()).read, 0, 'learner の会話は引き続き除外する');
  assert.equal(calls, 2);
  const many = `fake-${crypto.randomUUID()}`;
  await runFake(many, 'echo:bot の会話の初期指示');
  for (let i = 0; i < 7; i++) await runFake(many, `覚えて: 定例の確認項目 ${i + 1} を毎回最初に確認します。`);
  side.set(many, { backend: 'fake', lastModified: Date.now() + 2000, bot: { botId: OWL, kind: 'dm' } });
  const fourth = await learner.runNow();
  assert.equal(fourth.changed, 7, '5 件を超えても残りの候補を失わない');
  assert.equal(calls, 3, '40 件までの発言を 1 回の learner 会話でまとめて整理する（以前は 5 件ずつ別の会話）');
  assert.equal((await memory.list({ layer: OWL })).length, 9);
  const adopted = `fake-${crypto.randomUUID()}`;
  await runFake(adopted, 'echo:bot の会話の初期指示');
  await runFake(adopted, 'echo: 報告は要点を三つにまとめる。');
  await runFake(adopted, '今後はその案を採用します。');
  side.set(adopted, { backend: 'fake', lastModified: Date.now() + 3000, bot: { botId: OWL, kind: 'dm' } });
  const fifth = await learner.runNow();
  assert.equal(fifth.changed, 1);
  const adoptedEntry = (await memory.list({ layer: OWL })).find((entry) => entry.text.includes('要点を三つ'));
  assert.deepEqual(adoptedEntry.sources.map((source) => source.kind), ['message', 'message']);
  assert.notEqual(adoptedEntry.sources[0].messageId, adoptedEntry.sources[1].messageId);
  const weekly = await channels.create({ name: 'weekly' }, { kind: 'human' });
  await channels.post({ channelId: weekly.id, text: '週次の報告は月曜の朝に送る。' }, { kind: 'bot', botId: OWL });
  await channels.post({ channelId: weekly.id, text: '今後はその案を採用します。', mentions: [OWL] }, { kind: 'human' });
  await assert.rejects(fs.access(path.join(channels.dir, 'index.json')), { code: 'ENOENT' });
  const sixth = await learner.runNow();
  assert.equal(sixth.changed, 1);
  const channelAdoption = (await memory.list({ layer: OWL })).find((entry) => entry.text.includes('週次の報告'));
  assert.deepEqual(channelAdoption.sources.map((source) => source.kind), ['post', 'post']);
  assert.ok(channelAdoption.sources.every((source) => source.channelId === weekly.id));
  assert.notEqual(channelAdoption.sources[0].postId, channelAdoption.sources[1].postId);
  const restarted = createMemoryLearner({ dataDir: dir, channels, bots: botsOf, memory, host, clock, readPrefs: () => host.store.getPrefs(),
    readMessages: async (id) => fake.getMessages(id), listSessions });
  await restarted.start();
  assert.equal((await restarted.runNow()).read, 0, '再起動後も保存したカーソルから再開する');
  assert.equal(calls, 5, '再起動後に同じ発言でエージェントを呼び直さない');
  restarted.close();
  // 夜の整理は状態が分かっても約束を書かない。保存だけ（archive）の通常の記憶は材料（Existing memories）に入れない
  await memory.write({ layer: OWL, text: '保存だけに置いた古い記憶 ZZARCHIVEDZZ', tier: 'archive' }, { kind: 'human' }, {});
  await channels.post({ channelId: channel.id, text: '見積もりは来週の月曜までに出します。今後、見出しに飾りは付けないでほしい。', mentions: [OWL] }, { kind: 'human' });
  const prompts = [];
  host.internalCall = async ({ kind, prompt }) => {
    if (kind === 'sort') return { text: '{"items":[]}', callId: 'sort-call' }; // 夜の見直し（kind: sort）は、この節の数に入れない
    prompts.push(prompt);
    const statements = JSON.parse(prompt.split('\n').find((part) => part.startsWith('Human statements: '))?.slice('Human statements: '.length) ?? '[]');
    const index = statements.at(-1)?.index ?? 0;
    return { text: JSON.stringify({ memories: [
      { action: 'add', layer: OWL, kind: 'promise', text: '見積もりを来週の月曜までに出す約束です', sourceIndexes: [index] },
      { action: 'add', layer: OWL, kind: 'pref', text: '見出しに飾りは付けない（好み）', sourceIndexes: [index] },
      { action: 'add', layer: OWL, kind: 'promise', status: 'open', text: '見積もりは来週の月曜までに提出する', sourceIndexes: [index] },
    ] }), usage: null, callId: `call-promise-${prompts.length}` };
  };
  const beforePromise = (await memory.list({ layer: OWL })).length;
  const promised = await learner.runNow();
  const afterPromise = await memory.list({ layer: OWL });
  assert.equal(prompts.length, 1, '人の新しい発言があれば夜の整理が 1 回走る');
  assert.ok(!prompts[0].includes('ZZARCHIVEDZZ'), '保存だけ（archive）の記憶は夜の整理の材料に入れない');
  const promises = afterPromise.filter((entry) => entry.kind === 'promise');
  assert.equal(promises.length, 0, '状態の有無にかかわらず約束は記憶に書かない');
  assert.equal(promised.changed, 1);
  assert.equal(afterPromise.length, beforePromise + 1);
  assert.ok(afterPromise.some((e) => e.text.includes('見出しに飾りは付けない')), '継続する好みは書く');
  assert.ok(prompts[0].includes('Leave work commitments'), '整理の指示でも約束を除く');
  await channels.post({ channelId: channel.id, text: '見積もりは提出しました。', mentions: [OWL] }, { kind: 'human' });
  host.internalCall = async ({ prompt }) => {
    assert.ok(!prompt.includes('見積もりを来週の月曜までに出す約束です'), '前回の約束の候補は渡さない');
    return { text: JSON.stringify({ memories: [
      { action: 'add', layer: OWL, kind: 'promise', status: 'done', text: '見積もりを提出した', sourceIndexes: [0] },
    ] }), usage: null, callId: 'call-promise-done' };
  };
  assert.equal((await learner.runNow()).changed, 0);
  assert.equal((await memory.list({ layer: OWL })).filter((entry) => entry.kind === 'promise').length, 0);

  // 内部呼出しの上限時間切れは「止めた（OFF）」ではなく失敗。理由付きの停止（halted）へ回す（Issue #180）
  await runFake(many, '覚えて: 今後、時間切れの確認用に新しい文があります。');
  side.set(many, { ...side.get(many), lastModified: Date.now() + 5000 });
  host.internalCall = async () => ({ aborted: true, reason: 'timeout', usage: { inputTokens: 1 }, callId: 'call-timeout' });
  await learner.runNow().catch(() => {});
  assert.ok((await learner.status()).halted?.message.includes('timed out'), JSON.stringify(await learner.status()));
  learner.close();
  memory.stop();
  await channels.close();
  assert.equal(openCount(dir), 0, '閉じたあとは DB の接続が残らない（データ置き場を消せる）');
  t.ok('fake の人の発言だけを一度覚える', true);
} finally {
  clearInterval(keepAlive);
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
}
