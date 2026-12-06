// 入力欄の「/」の候補を、読めたものから順に返すための、走っている探索の登録簿（コマンド slashSkills の progressive）。
//
//   poll({ key, scan, after, start })
//     scan が無い（最初の呼び出し）: その key で走っている探索があれば、それに合流する（探索は 1 つだけ。2 つ目を始めない）。無ければ start で始める。
//       最初の 1 件が読める（か、探索が終わる）まで待って返す
//     scan がある（続きの呼び出し）: after 件目から先に増えたものが届く（か、読み込みの進みが変わる・終わる）まで待って返す（ロングポーリング）
//   返り値: { scan, from, skills, read, total, done }
//     skills は from 件目からの続き。from が 0 なら、受け取った側は持っている分を捨てて置き換える（追記だけでは直せないとき）
//     read / total は SKILL.md を読んだ数と、読むものの数（SKILL.md の無いフォルダーは数えない）。棒の割合
//
// 返す並びは、探索が決めた最終の並びの先頭から連なる分だけ（飛ばして後ろを先に返さない）。
// 読み終えた最終の並びが、途中で返した並びの続きにならないときだけ、from を 0 に戻して全部を返す。
// 時間の待ちは使わず、探索の進みの通知で起きる（コア内では秒数を直書きしない）
export function createSkillRuns({ max = 16 } = {}) {
  const runs = new Map();   // key → いちばん新しい探索
  let serial = 0;

  /** next が prev の続き（先頭の名前が同じ）か */
  const extendsOf = (prev, next) => next.length >= prev.length && prev.every((item, i) => item.name === next[i].name);
  const wake = (run) => { const waiting = [...run.waiters]; run.waiters.clear(); for (const resolve of waiting) resolve(); };
  const waitFor = (run) => new Promise(resolve => run.waiters.add(resolve));
  const tick = () => new Promise(resolve => setImmediate(resolve));

  /** 今の並び。進みの通知ごとに 1 回だけ作る（作るのが重いので、受け取った側が要るときに） */
  function items(run) {
    if (run.done || run.rendered === run.version || !run.list) return run.items;
    run.rendered = run.version;
    const next = run.list();
    if (!extendsOf(run.items, next)) run.broke = true;
    run.items = next;
    return run.items;
  }

  function begin(key, start) {
    const run = { id: `s${++serial}`, key, version: 0, rendered: -1, items: [], list: null, read: 0, total: 0, done: false, error: null, broke: false, waiters: new Set() };
    if (runs.size >= max) {
      for (const [k, old] of runs) { if (old.done || old.error) { runs.delete(k); break; } }
    }
    runs.set(key, run);
    const progress = ({ read, total, list }) => { run.read = read; run.total = total; run.list = list; run.version++; wake(run); };
    Promise.resolve().then(() => start({ progress })).then((final) => {
      const prev = items(run);
      if (!extendsOf(prev, final)) run.broke = true;
      run.items = final; run.read = run.total; run.done = true; run.list = null; wake(run);
    }, (error) => {
      run.error = error ?? new Error('slashSkills');
      if (runs.get(key) === run) runs.delete(key);
      wake(run);
    });
    return run;
  }

  async function poll({ key, scan, after = 0, start }) {
    let run = runs.get(key);
    const mine = Boolean(run && scan && run.id === scan);
    if (!mine && (!run || run.done || run.error)) run = begin(key, start);
    const have = mine ? after : 0;
    const ready = () => run.error || run.done || items(run).length > have;
    if (!ready()) {
      // 最初の呼び出しは最初の 1 件まで、続きは次の通知まで待つ
      do { await waitFor(run); } while (!mine && !ready());
      // 同じ瞬間に来た通知をまとめて 1 回で返す
      await tick();
    }
    if (run.error) throw run.error;
    const list = items(run);
    const from = run.broke || have > list.length ? 0 : have;
    return { scan: run.id, from, skills: list.slice(from), read: run.done ? run.total : run.read, total: run.total, done: run.done };
  }

  return { poll, size: () => runs.size };
}
