// 委譲タスクの記録（core/agent-tasks.mjs の records。数千件のほぼ全部が完了済み）から、動きのある行だけを引ける索引。
//
// 500ms ごとの kick・全端末へ配る running()・busy は、記録の全部を毎回なめていた（約 6,000 件で 1 回 約 3 ms。本番の 60 秒で kick だけ 約 0.4 秒）。
// 完了済みで通知も済んだ行は、kick が何もしない（停止の命令・通知・steer・実行の開始のどれにも当たらない）ので、先に除ける。
//
// hot（動きのある行）= 次のどれか。running() の出す行と、kick が手を出す行の和集合
//   - 終わっていない（queued / running / cancelling）・止めたかどうか確かめられていない（stopUnconfirmed）
//   - 完了通知がまだ依頼元に届いていない（none / pending / delivering）
//   - 残っているコマンド（activeCommands）がある（止まった子の裏のコマンドの片付け・長い実行の通知）
// 索引は「hot の行はかならず載っている」（余分に載るのは構わない。kick が見て外す）ことだけを守る。
// 行を書き換える所はかならず保存（write）を通るので、write が書いた行ごとに track する。載せ漏れは、
// 一定の回数ごとの全件の監査（audit）が見つけて足し、記録に残す（漏れても最大でその間隔だけ遅れる）。
//
// もう 1 つは親の会話ごとの表（children）。list(owner) と descendants が親で引く。parentSessionId は行ができたときに決まり、変わらない。
// どちらも順番は「記録に入った順」（rank）にそろえる。全件をなめていた今までと同じ順で行を返すため。

export function createTaskIndex({ get, isHot }) {
  const hot = new Set();
  const rank = new Map();
  const children = new Map();   // 親の会話の id → Set<taskId>
  let seq = 0;

  const rankOf = id => { let n = rank.get(id); if (n === undefined) { n = ++seq; rank.set(id, n); } return n; };
  const byRank = (a, b) => rankOf(a.taskId) - rankOf(b.taskId);
  const rowsOf = ids => { const out = []; for (const id of ids) { const r = get(id); if (r) out.push(r); } return out.sort(byRank); };

  function track(id) {
    const r = get(id);
    if (r && isHot(r)) hot.add(id); else hot.delete(id);
  }
  function add(r) {
    rankOf(r.taskId);
    const parent = r.parentSessionId;
    if (parent != null) { if (!children.has(parent)) children.set(parent, new Set()); children.get(parent).add(r.taskId); }
    track(r.taskId);
  }
  function remove(id, parent) {
    hot.delete(id); rank.delete(id);
    const set = children.get(parent);
    if (set) { set.delete(id); if (!set.size) children.delete(parent); }
  }

  return {
    add, remove, track, rankOf,
    // スレッドの会話を作り直すと、同じ根に記録上の親が複数ある。親のキーだけを逆引きする。
    parentGroups(roots, currentOf) {
      const groups = new Map(roots.map(id => [id, [id]]));
      for (const parent of children.keys()) {
        const current = currentOf(parent);
        if (current === parent) continue;
        groups.delete(parent);
        groups.get(current)?.push(parent);
      }
      return [...groups.values()];
    },
    byIds: ids => rowsOf(new Set(ids.filter(id => rank.has(id)))),
    childrenOfMany: owners => rowsOf(new Set(owners.flatMap(id => [...(children.get(id) ?? [])]))),
    /** 動きのある行（と extraIds の行）を、記録に入った順で返す */
    rows(extraIds = []) { return rowsOf(extraIds.length ? new Set([...hot, ...extraIds]) : hot); },
    /** 動きのある行のどれかが条件に合うか（順番は問わない） */
    some(predicate) { for (const id of hot) { const r = get(id); if (r && predicate(r)) return true; } return false; },
    /** 親の会話 owner が作った行を、記録に入った順で返す */
    childrenOf(owner) { const set = children.get(owner); return set ? rowsOf(set) : []; },
    get size() { return hot.size; },
    /**
     * 全件（all: 記録の行の配列）と照らす。hot なのに載っていない行を足し、その taskId を返す（親の表の載せ漏れも直す）。
     * 載っているが hot でない行は外す（これは漏れではない）
     */
    audit(all) {
      const missing = [];
      for (const r of all) {
        const id = r.taskId;
        const parent = r.parentSessionId;
        const orphan = !rank.has(id) || (parent != null && !children.get(parent)?.has(id));
        if (orphan) { add(r); missing.push(id); continue; }
        if (isHot(r)) { if (!hot.has(id)) { hot.add(id); missing.push(id); } } else hot.delete(id);
      }
      return missing;
    },
  };
}
