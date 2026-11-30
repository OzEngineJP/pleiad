import { createBranches, nodeKeys } from '../../branches.mjs';
import { rightPanelMoving, whileStill } from '../../panel-moving.mjs';
import { t } from '../../i18n.mjs';
import { makeBranchRow } from '../../branch-view.mjs';

export function createHistoryBranches(dependencies) {
  const {
    historyBodies, log, mainView, paintedFloor, refresh, requestHost, sessionStore, state, switchTo, syncHistory,
    thread,
  } = dependencies;
  const branches = createBranches({
    request: requestHost,
    lineageOf: sessionStore.lineage,
    // 枝の名前は一覧のタイトル。refresh() が保つものを読むだけで、筋の側に写しは持たない
    titleOf: (id) => state.sessions.find((x) => x.id === id)?.title ?? null,
  });

  // 発言の高さが変わったら（画像の読み込み・折り畳み・返答が伸びる）筋の位置を確かめる。
  // 脇の開閉で会話の幅が動いている間は毎コマ変わるので貼らず、動き終わりに 1 回貼る（setSidebar）。
  // 右の欄の開閉で動いている間も同じ（止まった合図でやり直す。web/panel-moving.mjs）。
  // 同じフレームの高さ変化はまとめ、位置が変わらなければ branch-view 側で SVG 更新を省く。
  // 止まった瞬間にやり直す口は relayoutBranchesStill の 1 つだけ（見張りも onLayout もここへ通す。口が 2 つだと同じやり直しが 2 度走る）
  let branchResizeFrame = null;

  let drawnSig = "";   // 筋を最後に貼ったときの会話の寸法

  const sizeSig = () => `${thread.clientWidth}x${thread.clientHeight}`;

  const scheduleBranchRelayout = () => {
    if (rightPanelMoving()) { relayoutBranchesStill(); return; }   // 動く間は走らせず、止まったときに 1 度
    if (branchResizeFrame !== null) return;
    branchResizeFrame = requestAnimationFrame(() => {
      branchResizeFrame = null;
      // 次のコマまでの間に右の欄が動き始めていたら、止まったときに回す
      if (document.body.classList.contains("side-moving")) return;
      // 止まった瞬間の見張りの発火は、直前の止まった合図ですでに今の寸法で貼り終えている。同じ寸法を 2 度貼らない
      if (sizeSig() === drawnSig) return;
      relayoutBranchesStill();
    });
  };

  if (typeof ResizeObserver === "function") new ResizeObserver(() => {
    if (document.body.classList.contains("side-moving")) return;
    scheduleBranchRelayout();
  }).observe(thread);

  /** Layout runs on append as well as resize; the spine exists even before the first turn. */
  function relayoutBranches() { mainView.relayoutBranches(); drawnSig = sizeSig(); }

  // 右の欄の開閉の動きの間は走らせず、止まったときに 1 度（開け閉めの最初に onLayout が呼ばれる。列の幅は動いている途中なので置き直しても無駄になる）
  const relayoutBranchesStill = whileStill(() => relayoutBranches());

  async function reloadBranches(ev) {
    const id = state.current;
    if (!id) return;
    const related = ev.parent?.sessionId === id || ev.sessionId === id || branches.has(ev.parent?.sessionId) || branches.has(ev.sessionId);
    if (!related) return;
    if (state.busy) { dependencies.pendingBranchReload = true; return; }
    await loadBranches(id);
    if (state.current !== id) return;
    if (state.busy) { dependencies.pendingBranchReload = true; return; }
    placeJunctions();
  }

  // 今の会話の家族が増えたなら系譜を読み直し、分岐点の印を置き直す
  const receiveHistoryFork = ev => refresh().then(() => reloadBranches(ev));

  /** 今の会話の系譜を読む。窓だけを持っているときは、手前を会話の概要（outline）で埋めて通し番号を揃える（web/branches.mjs） */
  const loadBranches = (id) => branches.load(id, state.messages, { base: state.base });

  function finishBranchChange() {
    state.busy = false;
    log.classList.remove('branch-transition');
    if (dependencies.pendingHistorySync) { dependencies.pendingHistorySync = false; syncHistory().catch(() => {}); }
    if (dependencies.pendingBranchReload) {
      dependencies.pendingBranchReload = false;
      reloadBranches({ sessionId: state.current }).catch(() => {});
    }
  }

  function paintBranchNames() {
    if (state.busy) { dependencies.pendingBranchReload = true; return; }
    if (!state.current || !branches.has(state.current)) return;
    placeJunctions();
  }

  /** A live assistant row can represent several persisted tool/thinking entries. */
  function branchAnchor(mi) { return mainView.branchAnchor(mi); }

  function branchSnapshots() {
    return new Map([...thread.querySelectorAll('.branch-row')].map(r => [r.dataset.key, r.snapshot()]));
  }

  function placeJunctions({ snapshots = branchSnapshots() } = {}) {
    const focused = document.activeElement?.closest('.branch-tip');
    const focusId = focused?.dataset.session;
    const focusKey = focused?.closest('.branch-row')?.dataset.key;
    for (const row of thread.querySelectorAll('.branch-row')) row.remove();
    thread.classList.toggle('branched', branches.has(state.current));
    if (!state.current) return [];
    // 分岐点は通し番号。窓の手前（まだ読んでいない発言）の分岐点は、読み足したときに出る
    const total = state.base + state.messages.length;
    const byNode = nodeKeys(branches.junctions(state.current), total);
    if (!byNode.size) {
      const parent = state.sessions.find(x => x.id === state.current)?.parent?.sessionId;
      if (parent) byNode.set(0, [{ id: parent, name: t('session.parentChat'), n: 0, back: true }]);
    }
    // Empty forks still have a selectable group before their first message.
    if (!state.messages.length && branches.has(state.current)) {
      const entries = [...branches.family.rows.values()].filter(r => r.id !== state.current)
        .map(r => ({ id: r.id, name: branches.nameOf(r.id), n: r.messages.length }));
      if (entries.length) byNode.set(-1, entries);
    }
    const added = [];
    for (const [mi, entries] of [...byNode].sort((a,b) => a[0]-b[0])) {
      if (mi >= 0 && mi < (paintedFloor()?.mi ?? 0)) continue;
      const key = `m:${mi}`;
      const all = branches.distinguish([{ id: state.current, name: branches.nameOf(state.current), n: Math.max(0, total-mi-1) }, ...entries],
        { id: state.current, messages: state.base ? undefined : state.messages });
      const row = makeBranchRow(key, all, state.current, switchTo, snapshots.get(key), historyBodies.tips);
      const anchor = mi >= 0 ? branchAnchor(mi) : null;
      // Two boundaries may share one live DOM row; keep their order.
      let after = anchor;
      while (after?.nextElementSibling?.classList.contains('branch-row')) after = after.nextElementSibling;
      if (after) after.after(row); else thread.querySelector('.spine').after(row);
      added.push(row);
    }
    relayoutBranches();
    if (focusId) {
      const group = added.find(r => r.dataset.key === focusKey);
      [...(group?.querySelectorAll('.branch-tip') ?? [])].find(t => t.dataset.session === focusId)?.focus({ preventScroll: true });
    }
    return added;
  }

  return {
    branches, relayoutBranches, relayoutBranchesStill, reloadBranches, loadBranches, finishBranchChange,
    paintBranchNames, branchAnchor, branchSnapshots, placeJunctions, receiveHistoryFork,
  };
}
