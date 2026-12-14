// 毎晩の整理の状態の決まり（DOM に触れない。設定 › bot の画面 web/ui/channels/MemoryOrganizer.tsx が使う。docs/design-system.md「設定 › bot」）。
// 材料は memory.learnStatus の返り（core/ops/memory.mjs）と、整理に使うエージェントの受動のログイン状態（probe なし）。
// 検査は tests/unit/memory-model.mjs。

/** 毎晩の整理が動くか。新しい core は status.enabled が実効値（memoryAutoLearn && !memoryLearnPaused）。
    無いときは設定キーで決める（memoryAutoLearn が欠けたままの利用者は OFF。paused の逆にはしない） */
export const learnEnabledOf = (status, prefs) =>
  typeof status?.enabled === 'boolean' ? status.enabled
    : prefs?.memoryAutoLearn === true && prefs?.memoryLearnPaused !== true;

/** 確定の未ログインだけ true。unconfirmed（受動で分からない）・pending（確認中）は「切れている」ではない */
export const authOutOf = (st) =>
  st?.supported === true && st.installed !== false && st.loggedIn === false && !st.pending && !st.unconfirmed;

/**
 * 払い先の都合（Plus の利用枠・ワークスペース）で整理を飛ばしている印（memory.learnStatus の billingSkipped）。
 * 数・払い先の種別・断りの符号だけが来る（ワークスペースの ID も発言も無い）ので、画面に出すのは「飛ばしている」と「古い発言が落ちうる」の 2 文だけ。
 * 毎晩の整理が止まっている（off）ときは出さない（飛ばしているのではなく動いていない）。
 *   near … 飛ばし始めてから読み返す期間（14 日）に近いか超えた（core が決める。古い発言は整理されないことがある）
 */
export function billingSkippedView(status, { enabled } = {}) {
  const skipped = status?.billingSkipped;
  if (!enabled || !skipped || typeof skipped !== 'object' || !(Number(skipped.count) > 0)) return null;
  return { near: skipped.nearLookback === true };
}
