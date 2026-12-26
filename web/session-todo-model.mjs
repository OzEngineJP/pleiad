// 会話の ToDo の面の、DOM に触れない計算（承認済みのモック temporary/mockups/session-todo.html の配置の式を移したもの）。
// 項目は core/todos.mjs の形（{ id, text, status, waiting, after, links, ... }。並び = 先に終える順）。
// - 初期表示は、未完了の項目どうしに枝分かれ・合流があればフロー、それ以外はリスト
// - 画面の編集は、依存の表（id → 先に終える id の配列）を組み替えて正規化し、todos.update の差分へ直す

/** id → 先に終える id（今ある項目だけ。自分と重なりは外す） */
export function afterMap(items) {
  const ids = new Set(items.map(i => i.id));
  return new Map(items.map(i => [i.id, [...new Set((i.after ?? []).filter(d => ids.has(d) && d !== i.id))]]));
}

/** 並びどおりの 1 本道（先頭以外が直前の 1 つだけを待つ）か */
function isOrderChain(items, deps) {
  return items.every((it, i) => {
    const d = deps.get(it.id) ?? [];
    return i ? d.length === 1 && d[0] === items[i - 1].id : d.length === 0;
  });
}

/** 依存の編集が必要な並びか。依存の無い並びや並びどおりの 1 本道は順番だけで表せる */
export function hasFlowDependencies(items) {
  if (items.length < 2) return false;
  const deps = afterMap(items);
  if (![...deps.values()].some(d => d.length)) return false;
  return !isOrderChain(items, deps);
}

/** 初期表示にフローを使うのは、未完了の項目どうしに分岐か合流があるときだけ */
export function isFlowGraph(items) {
  const deps = afterMap(items.filter(it => it.status !== 'done'));
  const parents = new Set();
  for (const ids of deps.values()) {
    if (ids.length > 1) return true;
    for (const id of ids) {
      if (parents.has(id)) return true;
      parents.add(id);
    }
  }
  return false;
}

/** 編集用の依存の表。依存のある並びなら after、それ以外なら並びの 1 本道 */
export function materialize(items, flow = hasFlowDependencies(items)) {
  if (flow) return afterMap(items);
  return new Map(items.map((it, i) => [it.id, i ? [items[i - 1].id] : []]));
}

/** 先に終える項目から並べ直す（安定。輪になった残りは元の順で後ろへ） */
export function topoOrder(items, deps) {
  const out = [], seen = new Set(), rest = [...items];
  while (rest.length) {
    const k = rest.findIndex(i => (deps.get(i.id) ?? []).every(d => seen.has(d)));
    if (k < 0) break;
    const [x] = rest.splice(k, 1);
    out.push(x); seen.add(x.id);
  }
  return [...out, ...rest];
}

/**
 * 依存の表を正規化する（モックの normalize）: 今ある項目だけにし、先に終える順に並べ、
 * 1 本道（根が 1 つで、どの項目も待つ・待たれるのが 1 つ以下）なら依存を全部外してリストへ戻す。
 * 返すのは新しい並び（id）と after の表
 */
export function normalizeAfter(items, deps) {
  const ids = new Set(items.map(i => i.id));
  const clean = new Map(items.map(i => [i.id, [...new Set((deps.get(i.id) ?? []).filter(d => ids.has(d) && d !== i.id))]]));
  const ordered = topoOrder(items, clean);
  return { order: ordered.map(i => i.id), after: isOrderChain(ordered, clean) ? new Map(ordered.map(i => [i.id, []])) : clean };
}

/** a は b を（間を挟んでも）先に必要とするか */
export function reaches(a, b, deps) {
  const seen = new Set();
  const go = (x) => {
    if (x === b) return true;
    if (seen.has(x)) return false;
    seen.add(x);
    return (deps.get(x) ?? []).some(go);
  };
  return go(a);
}

/** id を消した後の依存の表。id を待っていた項目は、id が待っていた項目を待つ（循環になる分はつながない） */
export function afterWithout(items, deps, id) {
  const next = new Map(items.filter(i => i.id !== id).map(i => [i.id, (deps.get(i.id) ?? []).filter(d => d !== id)]));
  for (const [x, own] of next) if (deps.get(x)?.includes(id)) {
    for (const d of deps.get(id) ?? []) if (!own.includes(d) && !reaches(d, x, next)) own.push(d);
  }
  return next;
}

/** 印の種類。待ち（先の項目が残っている）はフローのときだけ */
export function kindOf(item, flow) {
  if (item.status === 'done') return 'done';
  if (item.status === 'doing') return 'doing';
  return flow && item.waiting ? 'wait' : 'todo';
}

/** 末端（どの項目からも待たれていない）の id。フローで足す項目の after */
export function leaves(items, deps = afterMap(items)) {
  const used = new Set();
  for (const d of deps.values()) for (const x of d) used.add(x);
  return items.filter(i => !used.has(i.id)).map(i => i.id);
}

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

/**
 * 並びと after の変更を、todos.update の items へ直す。並びが変わったら新しい並びの順に全部を末尾へ送る
 * （core は項目ごとに順に当てるので、終わると新しい並びになる）
 */
export function changesFor(items, order, after) {
  const byId = new Map(items.map(i => [i.id, i]));
  const now = items.map(i => i.id);
  const out = new Map();
  const put = (id, patch) => out.set(id, { ...(out.get(id) ?? { id }), ...patch });
  if (!sameList(now, order)) for (const id of order) put(id, { before: null });
  for (const [id, d] of after) {
    const old = byId.get(id)?.after ?? [];
    if (byId.has(id) && !sameSet(old, d)) put(id, { after: [...d] });
  }
  const list = order.filter(id => out.has(id)).map(id => out.get(id));
  for (const [id, c] of out) if (!order.includes(id)) list.push(c);
  return list;
}

/** 並びの中で続いた完了（min 件以上）の塊 */
function doneRuns(items, min = 3) {
  const runs = [];
  let run = [];
  for (const it of items) {
    if (it.status === 'done') { run.push(it); continue; }
    if (run.length >= min) runs.push(run);
    run = [];
  }
  if (run.length >= min) runs.push(run);
  return runs;
}

/**
 * リストの配置（幅は 640px まで、真ん中に寄せる）。
 * fold なら、9 件以上の並びで 3 件以上続いた完了を「完了 N」の 1 行に畳む（流れ図と同じ）。
 * 畳んだ項目は測らない（rowH を呼ばない）。完了が数百件あっても、描き直しが見える行の数で済む
 */
export function layoutList(items, W, rowH, gap, deps = new Map(), { fold = false, expand = false, SW = 112, SH = 28 } = {}) {
  const children = new Map();
  for (const parents of deps.values()) for (const id of parents) children.set(id, (children.get(id) ?? 0) + 1);
  const branches = new Map();
  for (const { id } of topoOrder(items, deps)) {
    const parents = deps.get(id) ?? [];
    const paths = parents.map(parent => [
      ...(branches.get(parent) ?? []),
      ...((children.get(parent) ?? 0) > 1 ? [parent] : []),
    ]);
    const shared = paths[0]?.filter((branch, i) => paths.every(path => path[i] === branch)) ?? [];
    if (parents.length > 1) shared.pop();
    branches.set(id, shared);
  }
  const runs = fold && items.length > 8 ? doneRuns(items) : [];
  const stacks = new Map(), folded = new Map();
  if (!expand) for (const run of runs) {
    const key = `#done:${run[0].id}`;
    stacks.set(key, run.length);
    for (const it of run) folded.set(it.id, key);
  }
  const R = new Map(), lw = Math.min(W, 640), ox = (W - lw) / 2;
  let y = 0;
  for (const it of items) {
    const indent = Math.min(branches.get(it.id)?.length ?? 0, 4) * 16;
    const key = folded.get(it.id);
    if (key) {
      if (!R.has(key)) {
        R.set(key, { x: ox + indent, y, w: Math.min(SW, lw - indent), h: SH, o: 1 });
        y += SH + gap;
      }
      R.set(it.id, { ...R.get(key), o: 0 });
      continue;
    }
    const h = rowH(it, lw - indent);
    R.set(it.id, { x: ox + indent, y, w: lw - indent, h, o: 1 });
    y += h + gap;
  }
  const H = Math.max(0, y - gap);
  return { R, E: [], H, CW: W, stacks, canFold: runs.length > 0, B: { x0: ox, x1: ox + lw, y0: 0, y1: H } };
}

function completedStacks(order, deps) {
  const depsOf = id => deps.get(id) ?? [];
  const stacks = new Map(), folded = new Map();
  const done = new Set(order.filter(it => it.status === 'done').map(it => it.id));
  const addStack = (key, members) => {
    stacks.set(key, members.length);
    for (const id of members) folded.set(id, key);
  };
  if (order.length > 8) {
    // 旧版と同じく、先に終える順で、依存元をすべて含められる完了を集める。
    const leading = new Set();
    for (const { id } of order) {
      if (done.has(id) && depsOf(id).every(parent => leading.has(parent))) leading.add(id);
    }
    if (leading.size >= 3) addStack('#done', [...leading]);
  }
  const children = new Map();
  for (const { id } of order) for (const parent of depsOf(id)) {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
  }
  for (const { id } of order) {
    if (!done.has(id) || folded.has(id)) continue;
    const chain = [id];
    let tail = id;
    while (children.get(tail)?.length === 1) {
      const [child] = children.get(tail);
      if (child === id || !done.has(child) || folded.has(child) || depsOf(child).length !== 1) break;
      chain.push(child);
      tail = child;
    }
    if (chain.length >= 3) addStack(`#done:${id}`, chain);
  }
  return { stacks, folded };
}

/** つながった項目を最長路で段に分け、親の位置の平均で段の中を並べる */
function dependencyRows(nodes, W, K, cardHeight, stacks, edges) {
  const lay = new Map();
  for (const n of nodes) lay.set(n.id, n.deps.length ? 1 + Math.max(...n.deps.map(d => lay.get(d) ?? -1)) : 0);
  const nL = Math.max(0, ...lay.values()) + 1, Ls = Array.from({ length: nL }, () => []), par = new Map();
  for (const n of nodes) { par.set(n.id, []); Ls[lay.get(n.id)].push({ id: n.id }); }
  for (const n of nodes) for (const [index, d] of n.deps.entries()) {
    const e = { key: `${d}>${n.id}`, a: d, b: n.id, via: [], index, inputs: n.deps.length };
    edges.push(e);
    let prev = d;
    for (let k = lay.get(d) + 1; k < lay.get(n.id); k++) { const id = `~${e.key}:${k}`; par.set(id, [prev]); Ls[k].push({ id, dummy: e }); prev = id; }
    par.get(n.id).push(prev);
  }
  const pos = new Map();
  Ls.forEach((L, k) => {
    if (k) {
      const key = new Map(L.map((n, i) => { const p = par.get(n.id); return [n.id, [p.length ? p.reduce((s, x) => s + (pos.get(x) ?? 0), 0) / p.length : 0, i]]; }));
      L.sort((a, b) => key.get(a.id)[0] - key.get(b.id)[0] || key.get(a.id)[1] - key.get(b.id)[1]);
    }
    L.forEach((n, i) => pos.set(n.id, (i + 0.5) / L.length));
  });
  return Ls.map(L => {
    const gaps = K.GX * Math.max(0, L.length - 1);
    const fixed = n => n.dummy ? 10 : stacks.has(n.id) ? K.SW : 0;
    const available = W - gaps - L.reduce((sum, n) => sum + fixed(n), 0);
    const cards = L.filter(n => !fixed(n)).length;
    const width = Math.max(K.NW, Math.min(K.MAXW, Math.floor(available / Math.max(1, cards))));
    const cells = L.map(n => ({
      ...n,
      w: fixed(n) || width,
      h: n.dummy ? 0 : cardHeight(n.id, width),
    }));
    return { cells, w: cells.reduce((sum, n) => sum + n.w, gaps), h: Math.max(0, ...cells.map(n => n.h)) };
  });
}

/** 依存のある流れの下に、単独の項目を元の順で折り返して並べる */
export function layoutFlow(items, deps, W, K, rowH, expand = false) {
  const R = new Map(), E = [];
  const order = topoOrder(items, deps);
  const { stacks, folded } = completedStacks(order, deps);
  const canFold = stacks.size > 0;
  if (expand) {
    stacks.clear();
    folded.clear();
  }
  const nodes = new Map();
  for (const { id: itemId } of order) {
    const id = folded.get(itemId) ?? itemId;
    if (nodes.has(id)) continue;
    const parents = id === '#done' ? [] : (deps.get(itemId) ?? []).map(d => folded.get(d) ?? d).filter(d => d !== id);
    nodes.set(id, { id, deps: [...new Set(parents)] });
  }
  const connected = new Set();
  for (const { id, deps: parents } of nodes.values()) {
    for (const parent of parents) { connected.add(id); connected.add(parent); }
  }
  const byId = new Map(items.map(it => [it.id, it]));
  const cardHeight = (id, w) => stacks.has(id) ? K.SH : rowH(byId.get(id), w);
  const linked = [...nodes.values()].filter(n => connected.has(n.id));
  const rows = linked.length ? dependencyRows(linked, W, K, cardHeight, stacks, E) : [];
  const graphWidth = Math.max(0, ...rows.map(row => row.w));
  const CW = Math.max(W, graphWidth);
  let y = 0;
  for (const row of rows) {
    let x = (CW - row.w) / 2;
    for (const { id, dummy, w, h } of row.cells) {
      if (dummy) dummy.via.push({ x: x + w / 2, y: y + row.h / 2 });
      else R.set(id, { x, y, w, h, o: 1 });
      x += w + K.GX;
    }
    y += row.h + K.GY;
  }
  if (rows.length) y -= K.GY;
  for (const edge of E) {
    edge.inlet = (edge.index - (edge.inputs - 1) / 2)
      * Math.min(14, (R.get(edge.b).w - 24) / Math.max(1, edge.inputs - 1));
  }
  const separateStacks = [...stacks.keys()].filter(id => !connected.has(id));
  for (const id of separateStacks) {
    if (R.size) y += K.GY;
    R.set(id, { x: (CW - K.SW) / 2, y, w: K.SW, h: K.SH, o: 1 });
    y += K.SH;
  }
  const independent = items.filter(({ id }) => !folded.has(id) && !connected.has(id));
  if (independent.length) {
    if (R.size) y += K.GY + 4;
    const idealWidth = W < 420 ? K.NW : 178;
    const columns = Math.max(1, Math.min(6, independent.length, Math.floor((W + K.GX) / (idealWidth + K.GX))));
    const gaps = (columns - 1) * K.GX;
    const w = Math.max(K.NW, Math.min(K.MAXW, Math.floor((W - gaps) / columns)));
    const x0 = (CW - columns * w - gaps) / 2;
    for (let i = 0; i < independent.length; i += columns) {
      let rowHeight = 0;
      for (const [col, { id }] of independent.slice(i, i + columns).entries()) {
        const h = cardHeight(id, w);
        R.set(id, { x: x0 + col * (w + K.GX), y, w, h, o: 1 });
        rowHeight = Math.max(rowHeight, h);
      }
      y += rowHeight + K.GX;
    }
    y -= K.GX;
  }
  const visible = [...R.values()];
  for (const [id, key] of folded) R.set(id, { ...R.get(key), o: 0 });
  const B = {
    x0: visible.length ? Math.min((CW - graphWidth) / 2, ...visible.map(r => r.x)) : 0,
    x1: visible.length ? Math.max((CW + graphWidth) / 2, ...visible.map(r => r.x + r.w)) : 0,
    y0: 0, y1: y,
  };
  return { R, E, H: y, CW, stacks, canFold, B };
}

/** フローの先頭を等倍で開く。「全体を表示」を選んだときだけ収まる倍率を求める。 */
export function flowViewport(bounds, width, height, minZoom, fit = false) {
  const contentWidth = bounds.x1 - bounds.x0, contentHeight = bounds.y1 - bounds.y0;
  if (fit && (contentWidth <= 0 || contentHeight <= 0)) return { x: 0, y: 0, z: 1 };
  const z = fit ? Math.max(minZoom, Math.min(1, width / contentWidth, height / contentHeight)) : 1;
  return {
    x: (width - (bounds.x0 + bounds.x1) * z) / 2,
    y: z < 1 ? Math.max(0, (height - contentHeight * z) / 2) : 0,
    z,
  };
}

/** GitHub のプルリクエストの URL なら番号（文字列）、違えば ''。データは足さず、URL から見分ける */
export function pullRequestNumber(url) {
  return /^https?:\/\/(?:www\.)?github\.com\/[^/?#]+\/[^/?#]+\/pull\/(\d+)(?:[/?#]|$)/i.exec(String(url ?? ''))?.[1] ?? '';
}

/** 成果物の 1 件を、名前と場所に分ける（ファイルのリンク .file-where と同じ分け方）。プルリクエストは kind: 'pr' を足す */
export function linkParts(link) {
  if (link.kind === 'url') {
    const u = String(link.url ?? '').replace(/^https?:\/\//i, '');
    // プルリクエストは名前が無ければ「#番号」、場所はリポジトリまで見える URL（ドメインだけでは、どのリポジトリか分からない）
    const pr = pullRequestNumber(link.url);
    if (pr) return { kind: 'pr', name: link.title || `#${pr}`, where: u.replace(/[?#].*$/, '') };
    return { name: link.title || u, where: link.title ? u.split('/')[0] : '' };
  }
  const p = String(link.path ?? '').replace(/[\\/]+$/, ''), i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return { name: p.slice(i + 1) || p, where: i > 0 ? p.slice(0, i) : '' };
}

/** 入力欄の 1 行を、todos.update の addLinks の 1 件へ（種類は core が決める） */
export function linkInput(text) {
  const v = String(text ?? '').trim();
  return /^https?:\/\//i.test(v) ? { url: v } : { path: v };
}
