// 個人のクラウドのホストが、起動時の資格で持ち主の Plus の個人の置き場を開く試験。
// サーバー全体を立てず、core/place/host.mjs と偽の Plus の正本だけを本物で通す。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { botHostId, CLOSED, ItemError } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { createLedger } from '../../core/place/ledger.mjs';
import { createPlaceHost } from '../../core/place/host.mjs';
import { openPlaces } from '../../core/place/index.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installPlusPlace } from '../lib/plus-place.mjs';

export const name = 'personal-cloud-place';
export const title = '個人のクラウドの保存先: Plus の個人の置き場を開き、クラウドに残っている物を二重にせず足す';

const UID = 'user-1';
const tenantId = '11111111-1111-4111-8111-111111111111';
const cloudHostId = '22222222-2222-4222-8222-222222222222';
const runtime = { tenantId, cloudHostId, generation: 1, token: 'r'.repeat(43), uid: UID };
const sample = (kind, id, data = {}) => ({ kind, id, data: { ...SAMPLES[kind], ...data } });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, what, ms = 10_000) {
  for (const end = Date.now() + ms; ;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`${what} がそろわない`);
    await sleep(20);
  }
}

const session = {
  known: () => true, owner: () => null, snapshot: () => ({}), onChange: () => () => {},
  getIdToken: async () => { throw new Error('クラウドでは人のトークンを使わない'); },
  client: null,
};

function dataset(mark) {
  return [
    sample('channel', `${mark}-home`, { home: true, name: 'home' }),
    sample('channel', `${mark}-room`, { name: `${mark}の部屋`, members: [`${mark}-bot`] }),
    sample('channel', `${mark}-dm`, { kind: 'dm', botId: `${mark}-bot`, members: [`${mark}-bot`], name: '助手' }),
    sample('heading', '進行中', { order: 1 }),
    sample('bot', `${mark}-bot`),
    sample('bot_host', botHostId(`${mark}-bot`, 'cloud-host'), { botId: `${mark}-bot`, hostId: 'cloud-host' }),
    sample('memory', `${mark}-memory`, { botId: `${mark}-bot` }),
    sample('memory_log', `${mark}-log`, { botId: `${mark}-bot`, id: `${mark}-memory` }),
    sample('memory_use', `${mark}-memory`, { botId: `${mark}-bot` }),
    sample('todo', `${mark}-todo`, { botId: `${mark}-bot` }),
    sample('routine', `${mark}-routine`, { botId: `${mark}-bot`, channelId: `${mark}-home` }),
  ].map(item => JSON.parse(JSON.stringify(item)));
}

async function fixture(root, name) {
  const plus = await startFakePlus();
  plus.state.cloudHosts[tenantId] = { uid: UID, cloudHostId, workspaceKind: 'personal', generation: 1 };
  const place = installPlusPlace(plus, path.join(root, name));
  return { plus, place, close: async () => { place.close(); await plus.close(); } };
}

async function openHost(dataDir, apiBase) {
  fs.mkdirSync(dataDir, { recursive: true });
  createLedger(dataDir, { user: null });
  // 製品の onError は記録するだけ（閉じる時に打ち切った読み取りもここに来る）。投げると試験のプロセスごと落ちる
  const places = await openPlaces({ dataDir, onError: () => {} });
  const host = createPlaceHost({
    dataDir, hostId: () => 'cloud-host', places, openStore: file => openItemStore({ file }), session, cloud: runtime,
    apiBase, appVersion: 'test', localRows: async () => ({ roots: new Map(), sessions: 0 }), serverPages: () => null,
    usesServer: async () => false, personalTenant: async () => null, cloudHostId: async () => null, confirmShared: async () => {}, isShared: () => false,
    pinVoices: () => {}, hostName: () => 'cloud', onMoved: async () => {}, onChange: () => {}, onError: () => {},
  });
  return {
    dataDir, places, host,
    async start() { await host.start({ signIn: Promise.resolve(), noticed: [] }); },
    async close() { await host.close(); places.close(); },
  };
}

async function seed(dataDir, items) {
  fs.mkdirSync(dataDir, { recursive: true });
  const places = await openPlaces({ dataDir, onError: code => { throw new Error(code); } });
  try { await places.of(null).write(mirror => items.map(({ kind, id, data }) => mirror.change(kind, id, data))); }
  finally { places.close(); }
}

export default async function (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-personal-cloud-place-'));
  const close = [];
  try {
    // 空のクラウドは、人に聞かず Plus の空の個人の置き場を開く。書いた物は Plus に入る
    {
      const fake = await fixture(root, 'empty-plus'); close.push(fake.close);
      const one = await openHost(path.join(root, 'empty'), fake.plus.url); close.push(one.close);
      await one.start();
      await until(() => one.host.data.at === `plus:${UID}`, '空のクラウドが Plus を開く');
      t.ok('持ち主の保存先が PC でも、クラウドは Plus の空の置き場を開いて使える', one.places.targetOf(null) === `plus:${UID}`, `${one.host.data.at} ${one.places.targetOf(null)}`);
      await one.places.of(null).write(mirror => [mirror.change('channel', 'cloud-room', { ...SAMPLES.channel, name: 'cloud' })]);
      t.ok('クラウドから書いたチャンネルは写しに残る', one.places.of(null).list('channel').some(({ id }) => id === 'cloud-room'));
    }

    // クラウドに残っている物は、起動時に Plus へ足す。返事だけを失っても、次の起動で続けて二重にしない
    {
      const fake = await fixture(root, 'filled-plus'); close.push(fake.close);
      const dir = path.join(root, 'filled');
      await seed(dir, dataset('old'));
      let cut = false;
      fake.place.hooks.write = async (items, save) => {
        if (!cut && items.some(({ kind }) => kind !== CLOSED)) {
          cut = true;
          await save();
          throw new ItemError('NO_STORAGE');
        }
        return save();
      };
      const first = await openHost(dir, fake.plus.url); close.push(first.close);
      await first.start();
      await until(() => cut, '行き先への書き込み');
      await first.close();

      const second = await openHost(dir, fake.plus.url); close.push(second.close);
      await second.start();
      await until(() => second.host.data.at === `plus:${UID}` && second.places.of(null).list('bot').some(({ id }) => id === 'old-bot'), '次の起動で移行が終わる', 15_000);
      const memories = await fake.place.memories(UID);
      t.ok('途中で返事を失っても、次の起動で続けて bot・チャンネル・記憶・ルーティン・ToDo を失わない',
        second.places.of(null).list('channel').length === 3 && second.places.of(null).list('bot').length === 1 && second.places.of(null).list('routine').length === 1
          && second.places.of(null).list('todo').length === 1 && memories.includes('old-memory'),
        JSON.stringify({ channels: second.places.of(null).list('channel').length, bots: second.places.of(null).list('bot').length, memories }));
      t.ok('移し直しで二重にならない', memories.filter(id => id === 'old-memory').length === 1 && second.places.of(null).list('bot').filter(({ id }) => id === 'old-bot').length === 1,
        JSON.stringify(memories));
      const itemCalls = fake.plus.state.calls.filter(call => call.path.startsWith('/v1/items/'));
      t.ok('正本の読み書きは、起動時の資格で呼ぶ', itemCalls.length > 0 && itemCalls.every(call => call.auth === `Bearer ${runtime.token}`), JSON.stringify(itemCalls.slice(0, 2)));

      // 持ち主が後で保存先を PC へ移す（Plus が閉じる）と、クラウドは自分の中の新しい置き場で続ける
      await second.close();
      await fake.place.put(UID, [{ kind: CLOSED, id: CLOSED, base: 0, data: { at: 1, by: 'pc', to: 'pc:abc@pc-host' } }]);
      const third = await openHost(dir, fake.plus.url); close.push(third.close);
      await third.start();
      await until(() => third.host.data.at?.startsWith('pc:'), '閉じた Plus から離れる');
      await third.places.of(null).write(mirror => [mirror.change('bot', 'later-bot', SAMPLES.bot)]);
      t.ok('使っていた Plus が閉じたら、クラウドの中で続けて書ける', third.places.of(null).list('bot').map(({ id }) => id).join() === 'later-bot',
        JSON.stringify([third.host.data.at, third.places.of(null).list('bot').map(({ id }) => id)]));
      await third.close();

      // Plus へ戻った（印が外れた）ら、次の起動でまた Plus を開き、その間に作った物を足す
      await fake.place.put(UID, [{ kind: CLOSED, id: CLOSED, base: (await fake.place.closedRev(UID)), data: null }]);
      const fourth = await openHost(dir, fake.plus.url); close.push(fourth.close);
      await fourth.start();
      await until(() => fourth.places.targetOf(null) === `plus:${UID}` && fourth.places.of(null).list('bot').some(({ id }) => id === 'old-bot'), 'Plus へ戻る');
      t.ok('Plus が開き直されたら、次の起動で Plus に戻り、その間の物を足す', fourth.places.of(null).list('bot').map(({ id }) => id).sort().join() === 'later-bot,old-bot',
        JSON.stringify(fourth.places.of(null).list('bot').map(({ id }) => id)));
    }

    // Plus が閉じている（ほかの保存先へ移した印がある）時は足さず、クラウドに残す
    {
      const fake = await fixture(root, 'closed-plus'); close.push(fake.close);
      await fake.place.put(UID, [{ kind: CLOSED, id: CLOSED, base: 0, data: { at: 1, by: 'pc', to: 'pc:abc@pc-host' } }]);
      const dir = path.join(root, 'closed');
      await seed(dir, [sample('bot', 'closed-bot'), sample('memory', 'closed-memory', { botId: 'closed-bot' })]);
      const one = await openHost(dir, fake.plus.url); close.push(one.close);
      await one.start();
      await sleep(500);
      t.ok('閉じた Plus には足さず、クラウドの物をクラウドに残す', one.host.data.at === 'pc' && one.places.of(null).list('bot').some(({ id }) => id === 'closed-bot')
        && !(await fake.place.memories(UID)).includes('closed-memory'), `${one.host.data.at} ${one.places.targetOf(null)}`);
    }

    // 移る途中で持ち主の PC が Plus からの移行を終えても、印と中身に触らない。when は閉じる瞬間
    for (const when of ['行き先を読む直前', '行き先へ書く直前']) {
      const fake = await fixture(root, `late-plus-${when}`); close.push(fake.close);
      await fake.place.put(UID, [{ ...sample('bot', 'pc-bot'), base: 0 }]);
      let mark = null;
      const shut = async () => { mark = (await fake.place.put(UID, [{ kind: CLOSED, id: CLOSED, base: 0, data: { at: 1, by: 'pc', to: 'pc:abc@pc-host' } }])).revs[0]; };
      if (when === '行き先を読む直前') fake.place.hooks.beforeRead = async (_uid, query) => { if (mark === null && query.kinds?.includes('channel')) await shut(); };
      else fake.place.hooks.write = async (items, save) => { if (mark === null && items.some(({ kind }) => kind !== CLOSED)) await shut(); return save(); };
      const dir = path.join(root, `late-${when}`);
      await seed(dir, [sample('bot', 'cloud-bot', { name: 'cloud' })]);
      const one = await openHost(dir, fake.plus.url); close.push(one.close);
      await one.start();
      await until(() => mark !== null, when);
      await sleep(500);
      const there = await fake.place.items(UID);
      t.ok(`${when}に Plus が閉じたら、印も中身も触らず、クラウドの物はクラウドに残る`,
        there.find(({ kind }) => kind === CLOSED)?.rev === mark && there.filter(({ kind }) => kind === 'bot').map(({ id }) => id).join() === 'pc-bot'
          && one.host.data.at === 'pc' && one.places.of(null).list('bot').some(({ id }) => id === 'cloud-bot') && !one.places.of(null).get(CLOSED, CLOSED),
        JSON.stringify({ at: one.host.data.at, mark, there: there.map(({ kind, id, rev }) => [kind, id, rev]) }));
      await one.close();
    }

    // 最初の読み取りが 1 回失敗しても、次の起動を待たずに移る
    {
      const fake = await fixture(root, 'flaky-plus'); close.push(fake.close);
      let failures = 0;
      fake.place.hooks.status = url => (url.endsWith('/read') && !failures++ ? 503 : 0);
      const dir = path.join(root, 'flaky');
      await seed(dir, dataset('flaky'));
      const one = await openHost(dir, fake.plus.url); close.push(one.close);
      await one.start();
      await until(() => failures, '失敗する読み取り');
      await until(() => one.host.data.at === `plus:${UID}` && one.places.of(null).list('bot').length, '試し直しで移る', 30_000);
      const ids = (await fake.place.items(UID)).map(({ kind, id }) => `${kind}/${id}`);
      t.ok('最初の読み取りが 503 でも、間をあけた試し直しで移る', ids.includes('bot/flaky-bot') && ids.includes('memory/flaky-memory'), JSON.stringify(ids));
      t.ok('試し直しで二重にならない', one.places.of(null).list('bot').length === 1 && one.places.of(null).list('channel').length === 3, JSON.stringify(ids));
    }

    // 書けた返事を失い、外すのにも続けて失敗する。残りがある間は足さない（足すと、後の片付けが今の分を消す）
    {
      const fake = await fixture(root, 'leftover-plus'); close.push(fake.close);
      let lost = false, refused = 0;
      fake.place.hooks.write = async (items, save) => {
        if (items.every(({ data }) => data === null) && refused < 3) { refused++; throw new ItemError('LIMIT'); }
        const result = await save();
        if (!lost) { lost = true; throw new ItemError('NO_STORAGE'); }
        return result;
      };
      const dir = path.join(root, 'leftover');
      await seed(dir, [sample('bot', 'kept-bot')]);
      const one = await openHost(dir, fake.plus.url); close.push(one.close);
      await one.start();
      await until(() => one.host.data.at === `plus:${UID}`, '残りを外してから移る', 45_000);
      const { leftovers } = JSON.parse(fs.readFileSync(path.join(dir, 'data-place.json'), 'utf8'));
      t.ok('外せていない残りがある間は足さず、外してから足す', refused === 3 && leftovers.length === 0 && (await fake.place.items(UID)).some(({ id }) => id === 'kept-bot'),
        JSON.stringify({ refused, leftovers: leftovers.length }));
    }

    // 会話が無く、状態の見出しだけがあるクラウドでも、見出しを置いていかない
    {
      const fake = await fixture(root, 'heading-plus'); close.push(fake.close);
      const dir = path.join(root, 'heading');
      await seed(dir, [sample('heading', '残す', { order: 1 })]);
      const one = await openHost(dir, fake.plus.url); close.push(one.close);
      await one.start();
      await until(() => one.host.data.at === `plus:${UID}`, '見出しだけのクラウドが Plus を開く');
      await sleep(500);
      t.ok('見出しだけのクラウドも、見出しを Plus へ足してから開く', one.places.of(null).list('heading').some(({ id }) => id === '残す'),
        JSON.stringify(one.places.of(null).list('heading').map(({ id }) => id)));
    }
  } finally {
    for (const stop of close.reverse()) await stop().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
