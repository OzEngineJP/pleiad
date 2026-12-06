// 入力欄の「/」の候補を、読めた分から順に返す仕組み（core/skills-progressive.mjs と、core/context-scan.mjs の progress）。
//
// 見張りたいのは 5 つ。
//  1. 返すのは最終の並びの先頭から連なる分だけ（飛ばして後ろを先に返さない）
//  2. 同じ場所の 2 つ目の呼び出しは、走っている探索に合流する（探索は 1 つ）
//  3. 続きの呼び出しは、増えるか終わるまで待ち、from 件目からの続きだけを返す
//  4. 棒の割合の分母は SKILL.md のあるフォルダーだけ（無いフォルダーは数えない。棒が戻らない）
//  5. progress を渡さない呼び出し（チャンネルの流れ など）は今までどおり
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSkillRuns } from '../../core/skills-progressive.mjs';
import { createContextSettings, DEFAULT_SCAN, KINDS, defaultKind } from '../../core/context-settings.mjs';
import { scanContext, skillList } from '../../core/context-scan.mjs';

export const name = 'skills-progressive';
export const title = '「/」の候補を読めた分から返す（走っている探索への合流・先頭から連なる分・棒の分母）';

const item = (n) => ({ name: n });
const later = (ms) => new Promise((r) => setTimeout(r, ms));

export default async function (t) {
  // ---- 登録簿: 手で進められる探索
  const control = () => {
    const c = { starts: 0, list: [], read: 0, total: 0 };
    c.start = ({ progress }) => new Promise((resolve) => {
      c.starts++;
      c.progress = progress;
      c.resolve = resolve;
    });
    c.finish = (final) => { const go = () => (c.resolve ? c.resolve(final) : setImmediate(go)); go(); };
    // start は次のマイクロタスクで呼ばれる。まだなら、呼ばれてから知らせる
    c.say = (list, read, total) => {
      c.list = list;
      const tell = () => (c.progress ? c.progress({ read, total, list: () => c.list }) : setImmediate(tell));
      tell();
    };
    return c;
  };

  const runs = createSkillRuns();
  const c1 = control();
  const first = runs.poll({ key: 'k', start: c1.start });
  let settled = false;
  first.then(() => { settled = true; });
  await later(5);
  t.ok('最初の 1 件が読めるまでは待つ', !settled && c1.starts === 1);

  c1.say([item('a'), item('b')], 2, 5);
  const got1 = await first;
  t.ok('読めた分（先頭から連なる分）を返す', got1.skills.map((s) => s.name).join() === 'a,b' && got1.from === 0 && got1.done === false, JSON.stringify(got1));
  t.ok('read と total（棒の割合）を返す', got1.read === 2 && got1.total === 5);
  t.ok('探索の番号を返す', typeof got1.scan === 'string' && got1.scan.length > 0);

  // 合流: 走っている間の 2 つ目の呼び出しは、探索を始め直さない
  const joined = await runs.poll({ key: 'k', start: c1.start });
  t.ok('同じ場所の 2 つ目の呼び出しは走っている探索に合流する', c1.starts === 1 && joined.scan === got1.scan && joined.skills.map((s) => s.name).join() === 'a,b', `starts=${c1.starts}`);
  const other = control();
  const otherPoll = runs.poll({ key: 'other', start: other.start });
  other.say([item('z')], 1, 1);
  await otherPoll;
  t.ok('別の場所は別の探索', other.starts === 1 && c1.starts === 1);

  // 続き: 増えるまで待ち、from 件目からの続きだけ返す
  const next = runs.poll({ key: 'k', scan: got1.scan, after: 2, start: c1.start });
  let nextSettled = false;
  next.then(() => { nextSettled = true; });
  await later(5);
  t.ok('続きの呼び出しは、増えるまで待つ', !nextSettled);
  c1.say([item('a'), item('b'), item('c')], 3, 5);
  const got2 = await next;
  t.ok('続きは from 件目から先だけ返す', got2.from === 2 && got2.skills.map((s) => s.name).join() === 'c' && got2.done === false, JSON.stringify(got2));

  // 進みだけが変わったときも返す（棒が進む。行は増えない）
  const bar = runs.poll({ key: 'k', scan: got1.scan, after: 3, start: c1.start });
  c1.say([item('a'), item('b'), item('c')], 4, 5);
  const got3 = await bar;
  t.ok('行が増えなくても、進みが変われば返す', got3.skills.length === 0 && got3.from === 3 && got3.read === 4, JSON.stringify(got3));

  // 終わり
  const end = runs.poll({ key: 'k', scan: got1.scan, after: 3, start: c1.start });
  c1.finish([item('a'), item('b'), item('c'), item('d')]);
  const got4 = await end;
  t.ok('終わったら done と、残りの続き（read は total に揃う）', got4.done === true && got4.from === 3 && got4.skills.map((s) => s.name).join() === 'd' && got4.read === got4.total, JSON.stringify(got4));
  // 終わった探索には合流しない（取り直す）
  const c1b = control();
  const again = runs.poll({ key: 'k', start: c1b.start });
  c1b.finish([item('x')]);
  const got5 = await again;
  t.ok('終わった後の呼び出しは新しく探索する', c1b.starts === 1 && got5.scan !== got1.scan && got5.done === true && got5.skills.map((s) => s.name).join() === 'x');

  // 先頭から連なる分だけ: 並びが途中で変わり、返した分の続きにならなくなったら、from を 0 に戻して全部返す
  const c2 = control();
  const r2 = createSkillRuns();
  const p1 = r2.poll({ key: 'k', start: c2.start });
  c2.say([item('a'), item('b')], 2, 4);
  const s1 = await p1;
  const p2 = r2.poll({ key: 'k', scan: s1.scan, after: 2, gen: s1.gen, start: c2.start });
  c2.say([item('z'), item('a'), item('b')], 3, 4);
  const s2 = await p2;
  t.ok('返した分の続きにならない並びになったら from を 0 に戻して全部返す', s2.from === 0 && s2.skills.map((s) => s.name).join() === 'z,a,b', JSON.stringify(s2));
  t.ok('組み直しで gen が 1 つ増える', s2.gen === s1.gen + 1, `${s1.gen} → ${s2.gen}`);

  // S3: 一度組み直した後は、新しい gen を持つ続きの呼び出しに from=0 を返し続けない（broke が戻らない不具合）
  const p3 = r2.poll({ key: 'k', scan: s2.scan, after: 3, gen: s2.gen, start: c2.start });
  c2.say([item('z'), item('a'), item('b'), item('c')], 4, 4);
  const s3 = await p3;
  t.ok('組み直しの後の続きは、gen が合っていれば from 件目からの続きだけ返す', s3.from === 3 && s3.skills.map((s) => s.name).join() === 'c' && s3.gen === s2.gen, JSON.stringify(s3));
  // 古い gen を持つ続きは、増えていなくても全部返し直す
  const stale = await r2.poll({ key: 'k', scan: s2.scan, after: 4, gen: s1.gen, start: c2.start });
  t.ok('古い gen の続きは、全部を from=0 で返し直す', stale.from === 0 && stale.skills.length === 4, JSON.stringify(stale));

  // S4: 名前が同じでも、説明・出どころ・ヒントが変わったら続きではない（先頭の行が変わったので組み直し）
  for (const field of ['description', 'from', 'hint']) {
    const c = control(), r = createSkillRuns();
    const a = r.poll({ key: 'k', start: c.start });
    c.say([{ name: 'a', description: 'one', from: 'x', hint: 'h' }], 1, 3);
    const f1 = await a;
    const b = r.poll({ key: 'k', scan: f1.scan, after: 1, gen: f1.gen, start: c.start });
    c.say([{ name: 'a', description: 'one', from: 'x', hint: 'h', [field]: 'changed' }, { name: 'b' }], 2, 3);
    const f2 = await b;
    t.ok(`同じ名前でも ${field} が変わったら from を 0 に戻して置き換える`, f2.from === 0 && f2.skills.length === 2 && f2.gen === f1.gen + 1, JSON.stringify(f2));
  }
  {
    const c = control(), r = createSkillRuns();
    const a = r.poll({ key: 'k', start: c.start });
    c.say([{ name: 'a', description: 'one' }], 1, 3);
    const f1 = await a;
    const b = r.poll({ key: 'k', scan: f1.scan, after: 1, gen: f1.gen, start: c.start });
    c.say([{ name: 'a', description: 'one' }, { name: 'b' }], 2, 3);
    const f2 = await b;
    t.ok('中身が同じ行の続きは、組み直しにならない', f2.from === 1 && f2.gen === f1.gen, JSON.stringify(f2));
  }

  // M1: 並びを作る（list()）が投げたら、待っている呼び出しは失敗で戻り、次の呼び出しは取り直す（止まった探索に合流し続けない）
  {
    const c = control(), r = createSkillRuns();
    const a = r.poll({ key: 'k', start: c.start });
    let thrown = '';
    a.catch((e) => { thrown = e.message; });
    await later(5);
    let boom = true;
    c.say([], 0, 3);
    // list が投げる進み通知
    await new Promise((resolve) => setImmediate(resolve));
    c.progress({ read: 1, total: 3, list: () => { if (boom) throw new Error('list boom'); return [item('a')]; } });
    let message = '';
    try { await a; } catch (e) { message = e.message; }
    t.ok('list() が投げたら、待っていた呼び出しは失敗で戻る（止まったままにならない）', message === 'list boom', message || thrown);
    t.ok('失敗した探索は登録簿に残らない', r.size() === 0, String(r.size()));
    const c2b = control();
    const again = r.poll({ key: 'k', start: c2b.start });
    c2b.finish([item('ok')]);
    const fine = await again;
    t.ok('list() が投げた後の次の呼び出しは取り直す', c2b.starts === 1 && fine.skills.map((s) => s.name).join() === 'ok');
  }
  // M1: 続きの呼び出し（scan あり）で list() が投げても同じ
  {
    const c = control(), r = createSkillRuns();
    const a = r.poll({ key: 'k', start: c.start });
    c.say([item('a')], 1, 3);
    const f1 = await a;
    const b = r.poll({ key: 'k', scan: f1.scan, after: 1, gen: f1.gen, start: c.start });
    await later(5);
    c.progress({ read: 2, total: 3, list: () => { throw new Error('list boom 2'); } });
    let message = '';
    try { await b; } catch (e) { message = e.message; }
    t.ok('続きの待ちでも、list() が投げたら失敗で戻る', message === 'list boom 2', message);
    const c3b = control();
    const again = r.poll({ key: 'k', start: c3b.start });
    c3b.finish([item('x')]);
    t.ok('続きで失敗した後も、次の呼び出しは取り直す', (await again).skills.length === 1 && c3b.starts === 1);
  }

  // S1: 同じ持ち主（接続）が別の key を始めたら、前の探索は止め、前の探索が手放すのを待ってから新しい探索を始める
  {
    const owner = {};
    const r = createSkillRuns();
    let oldSignal, releaseOld, newStartedAfterOldReleased = null;
    let oldReleased = false;
    const oldStart = ({ signal }) => new Promise((resolve, reject) => {
      oldSignal = signal;
      releaseOld = () => { oldReleased = true; reject(Object.assign(new Error('aborted'), { code: 'SCAN_ABORTED' })); };
      signal.addEventListener('abort', () => setTimeout(releaseOld, 5), { once: true });
    });
    const oldPoll = r.poll({ key: 'A', owner, start: oldStart });
    oldPoll.catch(() => {});
    await later(5);
    const cn = control();
    const newStart = (args) => { newStartedAfterOldReleased = oldReleased; return cn.start(args); };
    const newPoll = r.poll({ key: 'B', owner, start: newStart });
    await later(2);
    t.ok('別の key を始めたら、前の探索を止める', oldSignal.aborted === true);
    let oldCode = '';
    try { await oldPoll; } catch (e) { oldCode = e.code; }
    t.ok('止めた探索を待っていた呼び出しは SCAN_ABORTED で戻る', oldCode === 'SCAN_ABORTED', oldCode);
    cn.say([item('n1')], 1, 1);
    const got = await newPoll;
    t.ok('新しい探索は、前の探索が錠を手放した後に始まる', newStartedAfterOldReleased === true, String(newStartedAfterOldReleased));
    t.ok('新しい探索の候補が届く', got.skills.map((s) => s.name).join() === 'n1');
    // 同じ key の再入は止めない（合流）
    const same = await r.poll({ key: 'B', owner, start: cn.start });
    t.ok('同じ key の呼び出しは止めずに合流する', cn.starts === 1 && same.scan === got.scan);
    // 接続が閉じたら止める
    const cc = control();
    const closing = r.poll({ key: 'C', owner, start: cc.start });
    closing.catch(() => {});
    await later(2);
    r.abortOwner(owner);
    let closeCode = '';
    try { await closing; } catch (e) { closeCode = e.code; }
    t.ok('abortOwner で走っている探索を止める', closeCode === 'SCAN_ABORTED', closeCode);
    // owner の無い呼び出し（チャンネルの流れ など）は互いに止めない
    const r0 = createSkillRuns();
    const x = control(), y = control();
    const px = r0.poll({ key: 'X', start: x.start }), py = r0.poll({ key: 'Y', start: y.start });
    x.say([item('x')], 1, 1); y.say([item('y')], 1, 1);
    t.ok('持ち主の無い探索は互いに止めない', (await px).skills[0].name === 'x' && (await py).skills[0].name === 'y');
  }

  // 失敗は呼び出しに返し、次の呼び出しは取り直す
  const c3 = control();
  const r3 = createSkillRuns();
  const bad = r3.poll({ key: 'k', start: () => Promise.reject(new Error('boom')) });
  let message = '';
  try { await bad; } catch (e) { message = e.message; }
  t.ok('探索が失敗したら呼び出しに返す', message === 'boom', message);
  const retry = r3.poll({ key: 'k', start: c3.start });
  c3.finish([item('ok')]);
  t.ok('失敗の後は取り直す', (await retry).skills.map((s) => s.name).join() === 'ok');

  // ---- 探索（scanContext）: progress で SKILL.md を並べて読み、読めた分を先頭から連なる順に知らせる
  const raw = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-skills-progressive-'));
  const tmp = await fs.realpath(raw);
  try {
    const home = path.join(tmp, 'home'), repo = path.join(tmp, 'repo');
    const write = async (file, text) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); };
    await fs.mkdir(path.join(repo, '.git'), { recursive: true });
    const names = ['one', 'two', 'three', 'four', 'five', 'six'];
    for (const n of names) await write(path.join(repo, '.agents/skills', n, 'SKILL.md'), `---\nname: ${n}\ndescription: ${n} の説明\n---\n${n}`);
    // SKILL.md の無いフォルダー（棒の分母に数えない）
    await fs.mkdir(path.join(repo, '.agents/skills/empty-a'), { recursive: true });
    await fs.mkdir(path.join(repo, '.agents/skills/empty-b'), { recursive: true });
    const settings = createContextSettings(path.join(tmp, 'data'), home);
    // この場所のプロジェクトのスキルを探す設定（tests/unit/context-scan.mjs と同じ）
    const withDirectory = { ...defaultKind(), directory: { sources: DEFAULT_SCAN.sources, excludePaths: [] } };
    await Promise.all(KINDS.map(kind => settings.set({ place: repo, kind, value: withDirectory })));
    const effective = await settings.get(repo);
    const options = { home, codexHome: path.join(home, '.codex'), claudeHome: path.join(home, '.claude'), only: ['skill'] };

    const plain = await scanContext(effective, options);
    const expected = skillList(plain).map((s) => s.name);
    t.ok('progress なしの探索は今までどおり（6 件）', expected.length >= 6 && names.every((n) => expected.includes(n)), expected.join());

    const seen = [];
    const final = await scanContext(effective, { ...options, progress: (p) => seen.push({ read: p.read, total: p.total, count: p.entries.filter((e) => e.kind === 'skill').length }) });
    t.ok('progress ありでも最終の並びは同じ', skillList(final).map((s) => s.name).join() === expected.join());
    const last = seen[seen.length - 1];
    t.ok('読み終わったら read は total に揃う', last && last.read === last.total && last.total >= expected.length, JSON.stringify(last));
    // 同じ場所を別の探索元（エージェント）からも探すので total は件数の倍になりうる。見たいのは、SKILL.md の無いフォルダーを数えないこと
    await fs.rm(path.join(repo, '.agents/skills/empty-a'), { recursive: true });
    await fs.rm(path.join(repo, '.agents/skills/empty-b'), { recursive: true });
    const without = [];
    await scanContext(effective, { ...options, progress: (p) => without.push({ read: p.read, total: p.total }) });
    t.ok('SKILL.md の無いフォルダーは total に数えない', without[without.length - 1].total === last.total, `${without[without.length - 1].total} / ${last.total}`);
    t.ok('SKILL.md の無いフォルダーがあっても、途中の total は読み終わりの値より増えない', seen.every((p) => p.total >= last.total));
    t.ok('total は途中で増えない（棒が戻らない）', seen.every((p, i) => i === 0 || p.total <= seen[i - 1].total));
    t.ok('read は戻らない', seen.every((p, i) => i === 0 || p.read >= seen[i - 1].read));
    t.ok('足せた行の数も戻らない（先頭から連なる分だけ足す）', seen.every((p, i) => i === 0 || p.count >= seen[i - 1].count));
    t.ok('進みを何度かに分けて知らせる', seen.length >= 3, String(seen.length));

    // 読みを遅らせて確かめる（読むのに時間がかかる場所の代わり）: 並列は 4 以下、終わる順が入れ替わっても並びは直列と同じ
    const realOpen = fs.open;
    let running = 0, peak = 0, opened = 0;
    const delays = [60, 5, 40, 1, 30, 10, 50, 2];   // 読み始めた順に当てる。終わる順が入れ替わる
    fs.open = async (file, ...rest) => {
      if (!String(file).endsWith('SKILL.md')) return realOpen(file, ...rest);
      const mine = delays[opened++ % delays.length];
      running++; peak = Math.max(peak, running);
      try { await later(mine); const handle = await realOpen(file, ...rest); return handle; }
      finally { running--; }
    };
    try {
      const arrivals = [];
      const slow = await scanContext(effective, { ...options, progress: (p) => arrivals.push(p.entries.filter((e) => e.kind === 'skill').map((e) => e.name).join()) });
      t.ok('読みの並列は 4 本以下', peak >= 2 && peak <= 4, `peak=${peak}`);
      t.ok('終わる順が入れ替わっても、最終の並びは直列と同じ', skillList(slow).map((s) => s.name).join() === expected.join());
      // 途中で見える行は、いつも最終の並びの先頭から連なる分（飛ばさない）
      const finalNames = skillList(slow).map((s) => s.name);
      t.ok('途中の並びは、いつも最終の並びの先頭から連なる分', arrivals.every((names) => { const got = names ? names.split(',') : []; return got.length <= finalNames.length && got.every((n, i) => n === finalNames[i]); }), arrivals.slice(-3).join(' | '));
    } finally {
      fs.open = realOpen;
    }

    // 止める: signal が止まったら、次の SKILL.md を読む前に SCAN_ABORTED で終わる
    const controller = new AbortController();
    let readsAfterAbort = 0, abortedAt = -1, count = 0;
    fs.open = async (file, ...rest) => {
      if (String(file).endsWith('SKILL.md')) { count++; if (abortedAt >= 0) readsAfterAbort++; await later(5); }
      return realOpen(file, ...rest);
    };
    try {
      let code = '';
      try {
        await scanContext(effective, { ...options, signal: controller.signal, progress: (p) => { if (p.read >= 2 && abortedAt < 0) { abortedAt = count; controller.abort(); } } });
      } catch (e) { code = e.code; }
      t.ok('signal が止まったら SCAN_ABORTED で終わる', code === 'SCAN_ABORTED', code);
      // 止めた時点で読み始めていた分（他の 3 本）は読み終えるが、新しくは読み始めない（全部は読まない）
      t.ok('止めた後は、次の SKILL.md を読み始めない', readsAfterAbort <= 3 && count < last.total, `after=${readsAfterAbort} count=${count} total=${last.total}`);
    } finally {
      fs.open = realOpen;
    }

    // 読み途中の遅い 1 件を待たずに離れる（遅い場所で、場所を替えたとき新しい側が待たされない）
    const slowAbort = new AbortController();
    fs.open = async (file, ...rest) => {
      if (String(file).endsWith('SKILL.md')) await later(3000);
      return realOpen(file, ...rest);
    };
    try {
      const began = Date.now();
      setTimeout(() => slowAbort.abort(), 40);
      let code = '';
      try { await scanContext(effective, { ...options, signal: slowAbort.signal, progress: () => {} }); } catch (e) { code = e.code; }
      const took = Date.now() - began;
      t.ok('読みが遅くても、止めたらその場で離れる（読み終わりを待たない）', code === 'SCAN_ABORTED' && took < 1500, `code=${code} took=${took}ms`);
    } finally {
      fs.open = realOpen;
    }
  } finally {
    await fs.rm(raw, { recursive: true, force: true });
  }
}
