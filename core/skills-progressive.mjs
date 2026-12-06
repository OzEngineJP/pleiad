// 入力欄の「/」の候補を、読めたものから順に返すための、走っている探索の登録簿（コマンド slashSkills の progressive）。
//
//   poll({ key, scan, after, gen, owner, start })
//     scan が無い（最初の呼び出し）: その key で走っている探索があれば、それに合流する（探索は 1 つだけ。2 つ目を始めない）。無ければ start で始める。
//       最初の 1 件が読める（か、探索が終わる）まで待って返す
//     scan がある（続きの呼び出し）: after 件目から先に増えたものが届く（か、読み込みの進みが変わる・終わる）まで待って返す（ロングポーリング）
//   返り値: { scan, gen, from, skills, read, total, done }
//     skills は from 件目からの続き。from が 0 なら、受け取った側は持っている分を捨てて置き換える（追記だけでは直せないとき）
//     gen は並びの世代。並びが「返した分の続き」にならない組み直しのたびに 1 つ増える。続きの呼び出しが持つ gen と違うときだけ、from を 0 に戻して全部を返す
//     read / total は SKILL.md を読んだ数と、読むものの数（SKILL.md の無いフォルダーは数えない）。棒の割合
//   start({ progress, signal }): 探索を始める。signal が止まったら、次の読みに進まずに終わる
//   owner: 同じ持ち主（接続）が別の key の探索を始めたら、前の探索は止める（探索の錠を握り続けて、新しい側が SCAN_BUSY で落ちないように）
//
// 返す並びは、探索が決めた最終の並びの先頭から連なる分だけ（飛ばして後ろを先に返さない）。
// 時間の待ちは使わず、探索の進みの通知で起きる（コア内では秒数を直書きしない）

/** 画面に出す 4 つ（名前・説明・出どころ・引数のヒント）が同じか。並びが続きかどうかは、これで比べる */
const same = (a, b) => a.name === b.name && a.description === b.description && a.from === b.from && a.hint === b.hint;

/** next が prev の続き（先頭の行が、画面に出す中身まで同じ）か */
const extendsOf = (prev, next) => next.length >= prev.length && prev.every((item, i) => same(item, next[i]));

export function createSkillRuns({ max = 16 } = {}) {
  const runs = new Map();       // key → いちばん新しい探索
  const owners = new WeakMap(); // 持ち主 → その持ち主が始めたいちばん新しい探索
  let serial = 0;

  const wake = (run) => { const waiting = [...run.waiters]; run.waiters.clear(); for (const resolve of waiting) resolve(); };
  const waitFor = (run) => new Promise(resolve => run.waiters.add(resolve));
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const active = (run) => Boolean(run) && !run.done && !run.error;

  /** 探索を失敗にする。登録簿から外し、待っている呼び出しを起こす（次の呼び出しは取り直す） */
  function fail(run, error) {
    if (run.done || run.error) return;
    run.error = error ?? new Error('slashSkills');
    if (runs.get(run.key) === run) runs.delete(run.key);
    wake(run);
  }

  /** 止める。待っている呼び出しは SCAN_ABORTED で戻る */
  function abort(run) {
    if (!active(run)) return;
    fail(run, Object.assign(new Error('slashSkills aborted'), { code: 'SCAN_ABORTED' }));
    run.abort.abort();
  }

  /** 今の並び。進みの通知ごとに 1 回だけ作る（作るのが重いので、受け取った側が要るときに） */
  function items(run) {
    if (run.done || run.rendered === run.version || !run.list) return run.items;
    run.rendered = run.version;
    const next = run.list();
    if (!extendsOf(run.items, next)) run.gen++;
    run.items = next;
    return run.items;
  }

  /** items を呼ぶ。並びを作るのが投げたら、その探索を失敗にして捨てる（止まった探索に、次の呼び出しが合流し続けないように） */
  function view(run) {
    try { return items(run); }
    catch (error) { fail(run, error); throw run.error; }
  }

  function begin(key, start, owner) {
    const run = { id: `s${++serial}`, key, version: 0, rendered: -1, items: [], list: null, read: 0, total: 0, gen: 0, done: false, error: null,
      waiters: new Set(), abort: new AbortController(), settled: Promise.resolve() };
    if (runs.size >= max) {
      for (const [k, old] of runs) { if (old.done || old.error) { runs.delete(k); break; } }
    }
    const before = owner ? owners.get(owner) : null;
    if (before && before.key !== key) abort(before);
    runs.set(key, run);
    if (owner) owners.set(owner, run);
    const progress = ({ read, total, list }) => {
      if (!active(run)) return;
      run.read = read; run.total = total; run.list = list; run.version++; wake(run);
    };
    let started;
    run.settled = new Promise((resolve) => { started = resolve; });
    (async () => {
      try {
        // 前の探索が錠を手放すのを待ってから始める（止めた直後でも、新しい側が SCAN_BUSY にならない）
        if (before && before !== run) await before.settled;
        if (run.error) return;
        let final;
        try { final = await start({ progress, signal: run.abort.signal }); }
        finally { started(); }
        if (run.error) return;
        const prev = view(run);
        if (!extendsOf(prev, final)) run.gen++;
        run.items = final; run.read = run.total; run.done = true; run.list = null;
      } catch (error) {
        fail(run, error);
      } finally {
        started();
        wake(run);
      }
    })();
    return run;
  }

  async function poll({ key, scan, after = 0, gen, owner = null, start }) {
    let run = runs.get(key);
    const mine = Boolean(run && scan && run.id === scan);
    if (!mine && (!run || run.done || run.error)) run = begin(key, start, owner);
    const have = mine ? after : 0;
    // 持っている世代が古い（並びが組み直された）: 増えていなくても、全部を返し直す
    const stale = () => mine && Number.isInteger(gen) && gen !== run.gen;
    const ready = () => Boolean(run.error) || run.done || view(run).length > have || stale();
    if (!ready()) {
      // 最初の呼び出しは最初の 1 件まで、続きは次の通知まで待つ
      do { await waitFor(run); } while (!mine && !ready());
      // 同じ瞬間に来た通知をまとめて 1 回で返す
      await tick();
    }
    if (run.error) throw run.error;
    const list = view(run);
    const from = stale() || have > list.length ? 0 : have;
    return { scan: run.id, gen: run.gen, from, skills: list.slice(from), read: run.done ? run.total : run.read, total: run.total, done: run.done };
  }

  /** この持ち主（接続）が走らせている探索を止める（接続が切れたとき） */
  function abortOwner(owner) {
    const run = owner ? owners.get(owner) : null;
    if (run) abort(run);
  }

  return { poll, abortOwner, size: () => runs.size };
}
