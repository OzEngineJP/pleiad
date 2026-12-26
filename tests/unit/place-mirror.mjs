// 正本の写し（relay/items/mirror.mjs）。置き場は SQLite の実装をそのまま使い、切れる・返事だけを失うのを、その手前で起こす。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SAMPLES } from '../../relay/items/conformance.mjs';
import { CLOSED, ItemError } from '../../relay/items/contract.mjs';
import { createMirror } from '../../relay/items/mirror.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { openPlaces, PC } from '../../core/place/index.mjs';
import { openTeamPlace } from '../lib/team-place.mjs';

export const name = 'place-mirror';
export const title = '正本の写し: 追いつく・食い違いのやり直し・ためて送る・つなぎ先の切り替え';

const personal = { workspaceId: null, ownerUid: 'owner' }, viewer = { uid: 'owner' };

/** 切れる置き場。fail: 'before' は届かない、'after' は届いたが返事を失う、'code' は断る */
function flaky(store) {
  const state = { fail: null, writes: 0, beforeWrite: null };
  const down = () => { throw new Error('切れた'); };
  return Object.assign(state, {
    place: {
      async read(...args) { if (state.fail) down(); return store.read(...args); },
      async write(...args) {
        state.writes++;
        if (state.fail === 'before') down();
        const hook = state.beforeWrite;
        state.beforeWrite = null;
        await hook?.();
        const result = await store.write(...args);
        if (state.fail === 'after') down();
        return result;
      },
      watch: (...args) => store.watch(...args),
    },
  });
}

/** 同期の保存先。dieAt 番目の保存で落ちる */
function memoryDisk(state = null) {
  const disk = {
    state, saves: 0, dieAt: 0,
    load: () => structuredClone(disk.state),
    save({ key, queue, copy }) {
      if (++disk.saves === disk.dieAt || disk.dead) { disk.dead = true; throw new Error('落ちた'); }
      disk.state = structuredClone({ key, queue, copy: copy?.() ?? disk.state?.copy ?? null });
    },
  };
  return disk;
}

const codeOf = async (fn) => {
  try { await fn(); } catch (error) { return error instanceof ItemError ? error.code : `${error}`; }
  return null;
};

async function until(check) {
  for (const end = Date.now() + 5000; !check();) {
    if (Date.now() > end) return false;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return true;
}

const memory = (text, over) => ({ ...SAMPLES.memory, text, ...over });
let serial = 0;
/** 記憶を足す。中身と履歴を同じ write に入れる */
const remember = (mirror, id, text) => mirror.write(m => [m.change('memory', id, memory(text)), m.change('memory_log', `log-${++serial}`, { ...SAMPLES.memory_log, id })]);
const reword = (mirror, id, text) => mirror.write((m) => {
  const held = m.get('memory', id);
  return held ? [m.change('memory', id, { ...held.data, text }), m.change('memory_log', `log-${++serial}`, { ...SAMPLES.memory_log, op: 'edit', id, h: held.data.h })] : [];
});
const forget = (mirror, id) => mirror.write(m => [m.change('memory', id, null), m.change('memory_log', `log-${++serial}`, { ...SAMPLES.memory_log, op: 'forget', id })]);
const texts = mirror => mirror.list('memory').map(item => item.data.text).sort().join('、');
const logs = mirror => mirror.list('memory_log').length;

export default async function (t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pleiad-place-mirror-'));
  const stores = [], mirrors = [];
  const newStore = (options = {}) => {
    const store = openItemStore({ file: path.join(dir, `place-${stores.length}.db`), ...options });
    stores.push(store);
    return store;
  };
  const errors = [];
  const newMirror = async (place, { key = 'a', disk = null, scope = personal, kinds = null } = {}) => {
    const mirror = createMirror({ key, scope, viewer, disk, kinds, onError: error => errors.push(error) });
    mirrors.push(mirror);
    if (place) await mirror.connect(place);
    return mirror;
  };
  const withBot = async (store) => {
    const mirror = await newMirror(store);
    await mirror.write(m => [m.change('bot', 'b1', SAMPLES.bot)]);
    return mirror;
  };

  try {
    // ── 追いつく ──
    {
      const store = newStore();
      const one = await withBot(store), two = await newMirror(store);
      const seen = [], own = [];
      two.onChange(marks => seen.push(marks));
      one.onChange(marks => own.push(marks));
      const { revs } = await one.write(m => [m.change('channel', 'c1', { ...SAMPLES.channel, archivedAt: undefined })]);
      t.ok('書き込みが、自分の写しにはすぐ、もう 1 つの写しには合図で届く', one.get('channel', 'c1')?.rev === revs[0] && await until(() => two.get('channel', 'c1')?.rev === revs[0]));
      t.ok('知らせは、書いた側でも受けた側でも同じ形', JSON.stringify(own[0]) === '[{"kind":"channel","id":"c1"}]' && JSON.stringify(seen[0]) === JSON.stringify(own[0]));
      const removed = id => [one, two].map(mirror => mirror.isRemoved('channel', id)).join();
      t.ok('ある物も、一度も無い物も、消された物ではない', removed('c1') === 'false,false' && removed('c9') === 'false,false');
      await one.write(m => [m.change('channel', 'c1', null)]);
      t.ok('消した物も届く', await until(() => !two.get('channel', 'c1') && !two.list('channel').length));
      t.ok('消された物だと、消した側でも受けた側でも、後から読み始めた写しでも分かる', removed('c1') === 'true,true' && (await newMirror(store)).isRemoved('channel', 'c1'));
      await two.write(m => [m.change('heading', '大事', SAMPLES.heading)]);
      await two.write(m => [m.change('heading', '大事', null)]);
      await two.write(m => [m.change('heading', '大事', SAMPLES.heading)]);
      t.ok('消した物と同じ名前で、もう一度作れる（作り直した物は、消された物ではない）', two.list('heading').length === 1 && !two.isRemoved('heading', '大事'));
      t.ok('何も書かない write は通る', (await one.write(() => [])).revs.length === 0);
      t.ok('形の違う物は、置き場へ送る前に断る', await codeOf(() => one.write(m => [m.change('heading', 'x', { icon: 1 })])) === 'INVALID');
      const only = await newMirror(store, { kinds: ['heading'] });
      t.ok('読む種類を絞れる', only.list('heading').length === 1 && !only.list('bot').length);
      two.onChange(() => { throw new Error('聞き手'); });
      await one.write(m => [m.change('bot', 'b1', null)]);
      t.ok('聞き手が失敗しても、写しは追いつく', await until(() => !two.get('bot', 'b1')));
    }

    // ── 食い違い ──
    {
      const store = newStore(), line = flaky(store);
      const other = await withBot(store);
      await remember(other, 'm1', '朝');
      const mirror = await newMirror(line.place, { disk: memoryDisk() });
      line.beforeWrite = () => reword(other, 'm1', '昼');
      let built = 0;
      await mirror.write((m) => { built++; return [m.change('memory', 'm1', { ...m.get('memory', 'm1').data, text: `${m.get('memory', 'm1').data.text}と夜` })]; });
      t.ok('食い違ったら、続きを読んで作り直し、先に入った本文を戻さない', built === 2 && texts(mirror) === '昼');
      line.beforeWrite = () => remember(other, 'm2', '別の人');
      await Promise.all([remember(mirror, 'm3', '同時 1'), remember(mirror, 'm4', '同時 2')]);
      await until(() => mirror.get('memory', 'm2'));
      t.ok('同時に足した記憶は、どれも消えず二重にもならない', texts(mirror) === '別の人、同時 1、同時 2、昼' && logs(mirror) === 5, `${texts(mirror)} ${logs(mirror)}`);
      const code = await codeOf(() => mirror.write((m) => [{ ...m.change('memory', 'm1', memory('古い')), base: 1 }]));
      t.ok('何度やり直しても食い違えば CONFLICT で断る', code === 'CONFLICT');
    }

    {
      const store = newStore(), disk = memoryDisk(), other = await withBot(store);
      const line = flaky(store);
      const mirror = await newMirror(line.place, { disk, key: 'plus:owner' });
      line.beforeWrite = () => { throw new ItemError('FORBIDDEN'); };
      const code = await codeOf(() => remember(mirror, 'm1', '契約終了後'));
      t.ok('書き込み中に読むだけになっても記憶を残す', !code && texts(mirror) === '契約終了後', code);
      line.place.personalReadOnly = true;
      await mirror.write(m => [m.change('todo', 't1', SAMPLES.todo)]);
      t.ok('読むだけの間は記憶と ToDo を手元にためる', disk.state.queue.length === 2 && line.writes === 1);
      mirror.close();
      const again = await newMirror(line.place, { disk });
      t.ok('開き直しても契約再開前は送らない', line.writes === 1 && again.get('todo', 't1'));
      line.place.personalReadOnly = false;
      await again.connect(line.place);
      t.ok('再開すると記憶と ToDo が届く', await until(() => texts(other) === '契約終了後' && other.get('todo', 't1')) && disk.state.queue.length === 0);
      line.place.personalReadOnly = true;
      line.place.watch = () => () => {};
      await again.connect(line.place);
      await remember(again, 'm2', '移行する記憶');
      await again.write(m => [m.change('todo', 't2', SAMPLES.todo)]);
      await other.write(m => [m.change(CLOSED, CLOSED, SAMPLES[CLOSED])]);
      const next = newStore(), moved = await withBot(next);
      await again.switchTo('this-pc', next);
      t.ok('契約を再開せず移行しても記憶と ToDo が届く', await until(() => moved.get('memory', 'm2') && moved.get('todo', 't2')) && disk.state.queue.length === 0);
    }
    for (const target of ['none', 'plus:other', 'server']) {
      const disk = memoryDisk(), store = newStore(), line = flaky(store);
      // 別人への切り替えは、古い移行の印が見えていても追いかけない。
      if (target === 'plus:other') {
        const owner = await withBot(store);
        await owner.write(m => [m.change(CLOSED, CLOSED, SAMPLES[CLOSED])]);
      }
      line.place.personalReadOnly = true;
      const mirror = await newMirror(line.place, { disk, key: 'plus:owner' });
      await mirror.write(m => [m.change('todo', 'held', SAMPLES.todo)]);
      let reads = 0;
      line.place.read = async () => { reads++; throw new ItemError('UNAUTHORIZED'); };
      const code = await codeOf(() => mirror.switchTo(target, newStore()));
      t.ok('元の Plus が読めなくても切り替え、保留分を元の人に残す ' + target, !code && mirror.key === target
        && !mirror.get('todo', 'held') && disk.state.queue.length === 1 && disk.state.queue[0].key === 'plus:owner', code);
      t.ok('移行の可能性がある時だけ元の印を読みに行く ' + target, reads === (target === 'server' ? 1 : 0));
    }
    // ── ためて送る ──
    {
      const store = newStore(), line = flaky(store), disk = memoryDisk();
      const other = await withBot(store);
      await remember(other, 'm1', '一つ目');
      await remember(other, 'm2', '二つ目');
      const mirror = await newMirror(line.place, { disk });
      line.fail = 'before';
      const seen = [];
      mirror.onChange(marks => seen.push(marks));
      const first = await remember(mirror, 'm3', '切れている間');
      t.ok('切れている間の記憶は、ためて成功を返し、すぐ見える', first.revs === undefined && texts(mirror).includes('切れている間') && seen.length === 1 && !mirror.online);
      await mirror.write(m => [m.change('todo', 't1', SAMPLES.todo)]);
      await mirror.write(m => [m.change('todo', 't1', { ...m.get('todo', 't1').data, status: 'done' })]);
      await reword(mirror, 'm1', '一つ目を直した');
      await reword(mirror, 'm2', '二つ目を直した');
      await mirror.write(m => [m.change('memory_use', 'm3', { botId: 'b1', at: 5 })]);
      t.ok('ほかの種類は OFFLINE で断る', await codeOf(() => mirror.write(m => [m.change('heading', 'x', SAMPLES.heading)])) === 'OFFLINE');
      t.ok('ほかの種類が混ざっていれば、記憶ごと断る', await codeOf(() => mirror.write(m => [m.change('memory', 'm9', memory('x')), m.change('heading', 'x', SAMPLES.heading)])) === 'OFFLINE' && !mirror.get('memory', 'm9'));
      await forget(other, 'm2');
      await reword(other, 'm1', 'ほかで直した');

      // 落ちて、切れたまま起動し直す
      mirror.close();
      const again = await newMirror(line.place, { disk: memoryDisk(disk.state) });
      t.ok('切れたまま起動し直しても、写しとためた分が見える', texts(again) === '一つ目を直した、二つ目を直した、切れている間' && again.get('todo', 't1').data.status === 'done');
      const recovered = [];
      again.onChange(marks => recovered.push(marks));
      line.fail = null;
      t.ok('つながると、ためた分が届く', await until(() => again.online) && texts(again) === 'ほかで直した、切れている間');
      t.ok('つながり直したことは、中身が同じでも保存先の変化として知らせる', await until(() => recovered.at(-1)?.length === 0));
      await until(() => other.get('memory_use', 'm3'));
      t.ok('ほかで直した記憶も、ほかで消えた記憶も戻らず、消えた記憶の履歴は増えない', texts(other) === 'ほかで直した、切れている間' && logs(other) === 6 && other.get('todo', 't1').data.status === 'done', `${texts(other)} ${logs(other)}`);
      t.ok('送れた記憶の番号は、置き場の番号になる', again.get('memory', 'm3').rev === other.get('memory', 'm3').rev && again.get('memory', 'm3').rev > 0);
    }

    // ── 合図の線が残ったまま、読みだけが止まる ──
    {
      const store = newStore(), line = flaky(store);
      const mirror = await newMirror(line.place);
      const seen = [];
      mirror.onChange(marks => seen.push(marks));
      line.fail = 'before';
      mirror.check();
      t.ok('確かめ直して読めなければ、切れた扱いにする', await until(() => !mirror.online));
      line.fail = null;
      t.ok('戻ると、確かめ直した写しも保存先の変化として知らせる', await until(() => mirror.online && seen.at(-1)?.length === 0));
    }

    // ── 返事だけを失う ──
    {
      const store = newStore(), line = flaky(store);
      const other = await withBot(store);
      const mirror = await newMirror(line.place, { disk: memoryDisk() });
      line.fail = 'after';
      await remember(mirror, 'm1', '届いていた');
      await remember(mirror, 'm2', 'まだ');
      await until(() => other.get('memory', 'm1'));
      await reword(other, 'm1', 'ほかで直した');
      line.fail = null;
      await until(() => mirror.online);
      t.ok('届いていた分は送り直さず、その後のほかの変更も残る', texts(mirror) === 'ほかで直した、まだ' && logs(mirror) === 3, `${texts(mirror)} ${logs(mirror)}`);
      const plain = await newMirror(line.place);
      line.fail = 'before';
      t.ok('保存先を持たない写しは、ためずに断る', await codeOf(() => remember(plain, 'm5', 'x')) === 'OFFLINE' && !plain.get('memory', 'm5'));
      line.fail = null;
    }

    // ── 途中のどこで落ちても 1 回だけ入る ──
    {
      const wrong = [];
      let deaths = 0;
      for (const fail of ['before', 'after']) {
        for (let dieAt = 1; ; dieAt++) {
          const store = newStore(), line = flaky(store);
          const other = await withBot(store);
          await remember(other, 'm1', '元');
          const disk = memoryDisk(), accepted = [];
          const mirror = await newMirror(line.place, { disk });
          mirror.close();   // 写しが手元に残った所から始める
          const kept = memoryDisk(disk.state);
          kept.dieAt = dieAt;
          const running = await newMirror(line.place, { disk: kept });
          line.fail = fail;
          const steps = [
            ['足す', () => remember(running, 'm2', '足す')], ['直す', () => reword(running, 'm1', '直す')],
            ['消す', () => forget(running, 'm2')], ['戻す', () => remember(running, 'm2', '戻す')],
          ];
          for (const [step, run] of steps) { if (kept.dead) break; if (await codeOf(run) === null) accepted.push(step); }
          line.fail = null;
          if (!kept.dead) await running.connect(line.place);
          try { running.close(); } catch { /* 落ちた後の保存 */ }
          if (kept.dead) deaths++;

          const revived = await newMirror(line.place, { disk: memoryDisk(kept.state) });
          const has = step => accepted.includes(step);
          const got = texts(revived);
          // 成功を返した所までは必ず入る。最後の 1 つは、返す前に落ちても届いていることがある
          const m2 = has('戻す') ? ['戻す'] : has('消す') ? ['', '戻す'] : has('足す') ? ['足す', ''] : ['', '足す'];
          const m1 = has('直す') ? ['直す'] : ['元', '直す'];
          const fine = m1.includes(revived.get('memory', 'm1')?.data.text) && m2.includes(revived.get('memory', 'm2')?.data.text ?? '');
          const count = logs(revived) - 1;
          if (!fine || count < accepted.length || count > accepted.length + 1) wrong.push(`${fail}/${dieAt}: ${got} 履歴 ${count} 成功 ${accepted.join('・')}`);
          if (!kept.dead) break;
        }
      }
      t.ok('保存のどこで落ちても、成功を返した分が 1 回だけ入る', !wrong.length && deaths >= 8, `${deaths} 通り ${wrong.join(' / ')}`);
    }

    // ── 断られた回と、置き場の復元 ──
    {
      const store = newStore({ capBytes: 1500 }), line = flaky(store);
      const other = await withBot(store);
      await remember(other, 'm1', 'x'.repeat(500));
      const mirror = await newMirror(line.place, { disk: memoryDisk() });
      line.fail = 'before';
      await remember(mirror, 'm2', 'y'.repeat(900));
      await forget(mirror, 'm1');
      line.fail = null;
      t.ok('いっぱいで断られた回が、消す回を止めない', await until(() => mirror.online && !other.get('memory', 'm1')));
      await mirror.write(m => [m.change('todo', 't1', SAMPLES.todo)]);
      t.ok('断られた回は残り、空いた後に入る', await until(() => other.get('memory', 'm2')));
    }
    {
      const store = newStore(), file = path.join(dir, `place-${stores.length - 1}.db`);
      const writer = await withBot(store);
      await remember(writer, 'm1', '残る');
      const disk = memoryDisk();
      const mirror = await newMirror(store, { disk });
      const backup = path.join(dir, 'backup.db');
      writer.close(); mirror.close(); store.close();
      fs.copyFileSync(file, backup);
      const lost = openItemStore({ file });
      const late = await newMirror(lost, { disk });
      await remember(late, 'm2', '復元で消える');
      late.close(); lost.close();
      fs.copyFileSync(backup, file);
      const restored = openItemStore({ file });
      stores[stores.indexOf(store)] = restored;
      const after = await newMirror(restored, { disk });
      t.ok('バックアップから戻った置き場では、古い写しを捨てる', texts(after) === '残る');
    }

    // ── 移行と、つなぎ先の切り替え ──
    {
      const from = newStore(), to = newStore(), line = flaky(to);
      const owner = await withBot(from);
      await remember(owner, 'm1', '元の物');
      const disk = memoryDisk();
      const mirror = await newMirror(from, { disk });
      const target = await withBot(to);
      await remember(target, 'm8', '別の置き場の物');

      line.fail = 'before';
      const failed = await codeOf(() => mirror.switchTo('b', line.place));
      t.ok('行き先を読めなければ、元のまま使い続ける', failed !== null && mirror.key === 'a' && texts(mirror) === '元の物' && (await remember(mirror, 'm2', '続き')).revs.length === 2);
      line.fail = null;

      const cut = flaky(from);
      await mirror.connect(cut.place);
      cut.fail = 'before';
      await remember(mirror, 'm3', '元へ送る分');
      let told;
      mirror.onChange((marks) => { told = marks; });
      await mirror.switchTo('b', to);
      t.ok('替えると全部が入れ替わり、知らせは null', texts(mirror) === '別の置き場の物' && told === null && mirror.key === 'b' && disk.state.key === 'b');
      t.ok('替えた先に無いだけの物は、消された物ではない', !mirror.get('memory', 'm1') && !mirror.isRemoved('memory', 'm1'));
      await remember(mirror, 'm9', '新しい方へ');
      t.ok('元へためた分は、行き先へ混ざらない', !target.get('memory', 'm3') && await until(() => texts(target) === '別の置き場の物、新しい方へ'));
      mirror.close();
      const back = await newMirror(to, { disk });
      t.ok('起動し直しても、替えた先のまま', back.key === 'b' && texts(back) === '別の置き場の物、新しい方へ');
      await back.switchTo('a', from);
      t.ok('戻ると、元へためた分が 1 回だけ届く', await until(() => owner.get('memory', 'm3')) && texts(owner) === '元の物、元へ送る分、続き' && !owner.get('memory', 'm9'));

      // 移行: 印を書く → 写す → 替える
      const next = newStore();
      await owner.write(m => [m.change(CLOSED, CLOSED, SAMPLES[CLOSED])]);
      await until(() => back.get(CLOSED, CLOSED));
      const during = await remember(back, 'm4', '移している間');
      t.ok('移している間の記憶はため、ほかは CLOSED で断る', during.revs === undefined && await codeOf(() => back.write(m => [m.change('heading', 'x', SAMPLES.heading)])) === 'CLOSED');
      const moving = await newMirror(next);
      await moving.write(m => ['bot', 'memory', 'memory_log'].flatMap(kind => owner.list(kind).map(item => m.change(kind, item.id, item.data))));
      await back.switchTo('c', next);
      t.ok('移した先へ、ためた分も入る', await until(() => moving.get('memory', 'm4')) && texts(moving) === '元の物、元へ送る分、移している間、続き' && !owner.get('memory', 'm4'));
    }
    {
      const store = newStore();
      const owner = await withBot(store);
      await owner.write(m => [m.change(CLOSED, CLOSED, SAMPLES[CLOSED])]);
      const mirror = await newMirror(store, { disk: memoryDisk() });
      await remember(mirror, 'm1', '移している間');
      await owner.write(m => [m.change(CLOSED, CLOSED, null)]);
      t.ok('移すのをやめると、ためた分が元へ入る', await until(() => owner.get('memory', 'm1')));
    }

    // ── 書く相手が、まだ届いていない・見えない・消された ──
    {
      const from = newStore(), to = newStore();
      const old = await withBot(from), target = await newMirror(to);
      await old.write(m => [m.change('bot', 'b2', SAMPLES.bot), m.change('bot', 'b3', SAMPLES.bot)]);
      await remember(old, 'm1', '元');
      await remember(old, 'm2', '忘れる物');
      await old.write(m => [m.change(CLOSED, CLOSED, SAMPLES[CLOSED])]);
      const disk = memoryDisk(), mirror = await newMirror(from, { disk });
      const other = (id, botId) => mirror.write(m => [m.change('memory', id, memory(id, { botId })), m.change('memory_log', `log-${++serial}`, { ...SAMPLES.memory_log, id, botId })]);
      await remember(mirror, 'm3', '足した物');
      await reword(mirror, 'm1', '直した物');
      await forget(mirror, 'm2');
      await other('m4', 'b2');
      await mirror.write(m => [m.change('todo', 't1', { ...SAMPLES.todo, botId: 'b3' })]);
      await mirror.write(m => [m.change('todo', 't1', null)]);
      await other('m5', 'b3');

      // 行き先には b2 だけがあり、b3 は消された。b1 とその記憶は、まだ届いていない
      await target.write(m => [m.change('bot', 'b2', SAMPLES.bot), m.change('bot', 'b3', SAMPLES.bot)]);
      await target.write(m => [m.change('bot', 'b3', null)]);
      await mirror.switchTo('b', to);
      t.ok('待つ回は、関係のない後の回を止めない', await until(() => target.get('memory', 'm4')) && !target.get('memory', 'm3'));
      t.ok('確かに消された bot の分は捨て、届いていない bot の分は残す', await until(() => disk.state.queue.length === 3) && !target.get('memory', 'm5') && !mirror.get('memory', 'm5'));
      t.ok('残した分は、届くまでの間も見える', texts(mirror) === 'm4、直した物、足した物');
      mirror.close();
      const back = await newMirror(to, { disk });
      t.ok('起動し直しても残る', texts(back) === 'm4、直した物、足した物' && disk.state.queue.length === 3);

      await target.write(m => [m.change('bot', 'b1', SAMPLES.bot)]);
      t.ok('bot が届くと、足した物が入る', await until(() => target.get('memory', 'm3')) && await until(() => disk.state.queue.length === 2));
      t.ok('直す物・忘れる物は、その記憶が届くまで待つ', texts(target) === 'm4、足した物' && logs(target) === 2);
      await target.write(m => [m.change('memory', 'm1', memory('元')), m.change('memory', 'm2', memory('忘れる物'))]);
      t.ok('記憶が届くと、直した物・忘れた物が 1 回だけ入る', await until(() => disk.state.queue.length === 0) && await until(() => texts(target) === 'm4、直した物、足した物') && logs(target) === 4);
      back.close();
    }
    {
      const store = newStore(), line = flaky(store), disk = memoryDisk();
      const owner = await withBot(store);
      await remember(owner, 'm1', '元');
      const mirror = await newMirror(line.place, { disk });
      line.fail = 'before';
      await reword(mirror, 'm1', '直した物');
      await owner.write(m => [m.change('memory', 'm1', null)]);
      line.fail = null;
      await mirror.connect(line.place);
      t.ok('確かに消された記憶を直す回は捨てる', disk.state.queue.length === 0 && !mirror.get('memory', 'm1') && logs(owner) === 1);
    }

    // ── 普通のメンバーのホスト ──
    {
      const store = newStore(), team = openTeamPlace(store), disk = memoryDisk();
      /** そのホストの資格で、呼ばれるたびに見る置き場 */
      const seenBy = who => ({
        read: async (scope, _viewer, page) => team.place.read(scope, await team.as(who), page),
        write: async (scope, _viewer, items) => team.place.write(scope, await team.as(who), items),
        watch: async (scope, _viewer, onChange) => team.place.watch(scope, await team.as(who), onChange),
      });
      const line = flaky(seenBy('one')), kept = { scope: team.scope };
      const admin = await newMirror(seenBy('admin'), kept);
      await admin.write(m => [m.change('bot', 'b1', SAMPLES.bot)]);
      const mirror = await newMirror(line.place, { ...kept, disk });
      const marked = (id, h) => mirror.write(m => [m.change('memory', id, memory(id, { h })), m.change('memory_log', `log-${++serial}`, { ...SAMPLES.memory_log, id, h })]);
      const cut = async (fn) => { line.fail = 'before'; await fn(); line.fail = null; };

      await marked('m1', 'host-one');
      await cut(async () => { await marked('m2', undefined); await marked('m3', 'host-one'); });
      await mirror.connect(line.place);
      t.ok('普通のメンバーのホストのためた分は、自分の印の物が入り、印の無い物は残る', texts(admin) === 'm1、m3' && disk.state.queue.length === 1 && texts(mirror) === 'm1、m2、m3');

      await cut(async () => { await marked('m4', 'host-one'); await reword(mirror, 'm1', 'm1 を直した物'); });
      await team.change('one', { shared: false });
      await mirror.connect(line.place);
      t.ok('共有を外すと、ためた分は入らずに残る', mirror.online && texts(admin) === 'm1、m3' && disk.state.queue.length === 3);
      await team.change('one', { shared: true });
      await mirror.connect(line.place);
      t.ok('共有し直すと、残した分が 1 回だけ入る', await until(() => texts(admin) === 'm1 を直した物、m3、m4') && logs(admin) === 4 && disk.state.queue.length === 1);

      await team.change('one', { role: 'admin' });
      await mirror.connect(line.place);
      t.ok('管理者に変わると、印の無い物も入る', await until(() => texts(admin) === 'm1 を直した物、m2、m3、m4') && disk.state.queue.length === 0);
    }

    // ── ワークスペース ──
    {
      const store = newStore();
      const mine = await withBot(store);
      const line = flaky(store);
      line.place.personalReadOnly = true;
      const team = await newMirror(line.place, { disk: memoryDisk(), scope: { workspaceId: 'org', ownerUid: 'owner' } });
      await team.write(m => [m.change('bot', 'b1', SAMPLES.bot)]);
      await remember(team, 'm1', 'チーム');
      t.ok('個人の契約終了はチームに掛けない', line.writes === 2);
      await remember(mine, 'm1', '個人');
      t.ok('チームと個人は、同じ id でも混ざらない', texts(team) === 'チーム' && texts(mine) === '個人');
    }

    // ── ホストの置き場の選び方 ──
    {
      const dataDir = path.join(dir, 'data');
      fs.mkdirSync(dataDir);
      const said = [];
      const open = () => openPlaces({ dataDir, onError: code => said.push(code) });
      let places = await open();
      const told = [];
      places.onChange((workspaceId, marks) => told.push([workspaceId, marks]));
      for (const workspaceId of [null, 'org']) await places.of(workspaceId).write(m => [m.change('bot', 'b1', { ...SAMPLES.bot, name: workspaceId ?? '自分' })]);
      const names = () => places.all('bot').map(item => `${item.workspaceId}:${item.data.name}`).join();
      t.ok('ワークスペースごとに分かれ、all は全部を返す', names() === 'null:自分,org:org' && told.some(([id, marks]) => id === 'org' && marks?.[0]?.id === 'b1'));
      places.close();
      places = await open();
      t.ok('起動し直すと、最初から全部のワークスペースが読めている', names() === 'null:自分,org:org' && places.targetOf('org') === PC);

      const line = flaky(newStore());
      t.ok('知らないつなぎ先へは替えない', await codeOf(() => places.switchTo(null, 'server')) === 'OFFLINE' && places.targetOf(null) === PC);
      await places.of(null).write(m => [m.change(CLOSED, CLOSED, SAMPLES[CLOSED])]);
      await remember(places.of(null), 'm1', '移している間');
      await line.place.write(personal, viewer, places.of(null).list('bot').map(({ id, data }) => ({ kind: 'bot', id, base: 0, data })));
      places.provide('server', line.place);
      await places.switchTo(null, 'server');
      await until(() => places.of(null).get('memory', 'm1')?.rev);
      t.ok('個人だけを替えても、チームは元のまま', places.targetOf(null) === 'server' && places.targetOf('org') === PC && names() === 'null:自分,org:org' && !places.of('org').list('memory').length);

      line.fail = 'before';
      await remember(places.of(null), 'm2', '切れている間');
      places.close();
      places = await open();
      t.ok('つながる前から、前の写しとためた分が読める', places.targetOf(null) === 'server' && !places.of(null).online && texts(places.of(null)) === '切れている間、移している間');
      line.fail = null;
      places.provide('server', line.place);
      t.ok('つなぎ先を渡すと、ためた分が送られる', await until(() => places.of(null).online && places.of(null).get('memory', 'm2').rev > 0));
      await places.of(null).write(m => [m.change('heading', 'h1', SAMPLES.heading)]);
      await places.of(null).write(m => [m.change('heading', 'h1', null)]);
      places.provide('server', null);
      t.ok('使えなくなると、つながりだけが切れる', await until(() => !places.of(null).online) && places.of(null).list('memory').length === 2);
      places.close();
      places = await open();
      t.ok('つながる前から、消された物が分かる', !places.of(null).online && places.isRemoved(null, 'heading', 'h1') && !places.isRemoved(null, 'memory', 'm2') && !places.isRemoved('org', 'heading', 'h1'));
      places.close();
      t.ok('失敗は種類だけを知らせる', said.every(code => /^[A-Za-z_]+$/.test(code)), said.join());
    }

    const leaked = errors.filter(error => /記憶|元|チーム|m\d|log-/.test(error.message));
    t.ok('失敗の文に、中身も id も入らない', !leaked.length, leaked[0]?.message);
  } finally {
    for (const mirror of mirrors) try { mirror.close(); } catch { /* 閉じてある */ }
    for (const store of stores) try { store.close(); } catch { /* 閉じてある */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
