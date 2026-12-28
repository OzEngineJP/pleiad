// 夜の整理の設定は bot ごと（bot.memory）。全体の設定（memoryAutoLearn・memoryLearnPaused・memoryLearnAt・memoryLearnBackend）はもう読まない。
//   - 1 つでも自動で整理する bot があれば ON・全部止めていれば paused・時刻は動いている bot でいちばん早いもの
//   - 自動で整理していない bot に向けた発言は読まず、その bot の層には書かない
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { backend as fake } from '../../core/backends/fake.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { memoryPlaces as channelPlaces } from '../lib/places.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';

export const name = 'memory-learn-bots';
export const title = '夜の整理の設定は bot ごと: 1 つでも ON なら ON・全部止めたら paused・時刻は動いている bot の最早・全体の設定は読まない・ON でない bot には書かない';

const OWL = 'b_owl12345', FOX = 'b_fox12345';
const memoryOf = (extra = {}) => ({ autoLearn: true, paused: false, at: '02:00', backend: '', since: 1000, ...extra });

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-learn-bots-'));
  const keepAlive = setInterval(() => {}, 1000);
  try {
    const rows = [];
    const bots = { get: async ({ botId }) => rows.find((b) => b.id === botId) ?? null, list: async () => rows.map((b) => structuredClone(b)) };
    const bot = (id, memory) => ({ id, name: id, plain: false, memory: { ...memoryOf(), ...memory } });
    let at = new Date(2026, 9, 4, 3, 0).getTime();
    const clock = { now: () => at, setTimer: (fn) => fn, clearTimer: () => {} };
    const side = new Map();
    const channels = createChannelService({ places: channelPlaces(), dir: path.join(dir, 'channels') });
    await channels.start();
    const memory = createMemoryService({ dataDir: dir, places: await memoryPlaces([OWL, FOX]), channels });
    await memory.start();
    // 全体の設定は ON・05:00・paused だが、読まれない
    const host = { store: { getAll: async () => Object.fromEntries(side), get: async (id) => side.get(id) ?? {},
      getPrefs: async () => ({ backend: 'fake', memoryAutoLearn: true, memoryLearnPaused: true, memoryLearnAt: '05:00', memoryLearnFrom: 5 }) },
    getBackend: (id) => (id === 'fake' ? fake : null), listBackends: () => [fake], resolveModel: async () => '', resolveEffort: async () => '' };
    const asked = [];
    const ask = async (prompt) => {
      const line = prompt.split('\n').find((part) => part.startsWith('Human statements: '));
      const statements = JSON.parse(line.slice('Human statements: '.length));
      asked.push(statements.map((item) => item.text));
      return JSON.stringify({ memories: statements.flatMap((item) => [OWL, FOX].map((layer) => ({ action: 'add', layer, text: `覚えた: ${item.text}`.slice(0, 80), kind: 'pref', weight: 3, sourceIndexes: [item.index] }))) });
    };
    const learner = createMemoryLearner({ dataDir: dir, channels, bots, memory, host, clock, now: () => at,
      readMessages: async (id) => fake.getMessages(id), ask, listSessions: async () => [...side].map(([id, meta]) => ({ id, ...meta })) });

    let status = await learner.status();
    t.ok('bot が無ければ、全体の設定が ON でも OFF のまま（全体の設定は読まない）', status.enabled === false && status.paused === false && status.at === '02:00', JSON.stringify(status));

    rows.push(bot(OWL, { autoLearn: false }));
    status = await learner.status();
    t.ok('自動で整理する bot が無ければ OFF', status.enabled === false, JSON.stringify(status));

    rows[0] = bot(OWL, { at: '03:30' });
    status = await learner.status();
    t.ok('1 つの bot が ON なら ON・その時刻', status.enabled === true && status.paused === false && status.at === '03:30', JSON.stringify(status));

    rows.push(bot(FOX, { at: '01:15' }));
    status = await learner.status();
    t.ok('動いている bot が複数なら、時刻はいちばん早いもの', status.enabled === true && status.at === '01:15', JSON.stringify(status));

    rows[0] = bot(OWL, { at: '03:30', paused: true });
    rows[1] = bot(FOX, { at: '01:15', paused: true });
    status = await learner.status();
    t.ok('ON の bot が全部止まっていれば paused（走らない）', status.enabled === false && status.paused === true, JSON.stringify(status));

    rows[1] = bot(FOX, { at: '01:15' });
    status = await learner.status();
    t.ok('1 つでも動いていれば paused ではない', status.paused === false, JSON.stringify(status));

    // ---- 自動で整理していない bot の層には書かない
    rows.length = 0;
    rows.push(bot(OWL, { since: 1000 }), bot(FOX, { autoLearn: false }));
    const chat = `fake-${crypto.randomUUID()}`;
    // 会話の最初の発言は bot への初期指示なので読まない。2 つ目の発言から読む
    for (const prompt of ['はじめまして。', '覚えて: 今後、返事は短く、結論を最初に書いてください。']) {
      await fake.runTurn({ sessionId: chat, prompt, cwd: dir, mode: 'default', model: '',
        emit: () => {}, onPromptDelivered: () => {}, askPermission: async () => ({ allow: true }) });
    }
    side.set(chat, { backend: 'fake', lastModified: Date.now(), bot: { botId: OWL, kind: 'dm' } });
    const result = await learner.runNow();
    const owl = await memory.list({ layer: OWL }), fox = await memory.list({ layer: FOX });
    t.ok('自動で整理している bot の層にだけ書く（止めている bot の層には書かない）', result.changed >= 1 && owl.length >= 1 && fox.length === 0, JSON.stringify({ result, owl: owl.length, fox: fox.length }));

    // ---- 自動で整理している bot に向けた発言が無ければ、AI を呼ばない
    rows.length = 0;
    rows.push(bot(OWL, { autoLearn: false }), bot(FOX, { since: 1000 }));
    asked.length = 0;
    side.set(`fake-${crypto.randomUUID()}`, { backend: 'fake', lastModified: Date.now(), bot: { botId: OWL, kind: 'dm' } });
    const none = await learner.runNow();
    t.ok('ON でない bot に向けた発言は読まない（AI を呼ばない）', none.changed === 0 && asked.length === 0, JSON.stringify({ none, asked }));
  } finally {
    clearInterval(keepAlive);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
