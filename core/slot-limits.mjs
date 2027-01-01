// 上限で止まったばかりの枠（エージェント・モデル・アカウント）の記録（Issue #111）。委譲の自動の振り分けが飛ばす。
// 覚えるのはこのサーバーの間だけ（保存しない）。副作用はこのモジュールの Map だけ。
//
// - 保留は、エージェントが告げた解除の見込みまで。ただし最低 MIN_HOLD_MS（「0 seconds」でも、すぐ同じ枠へ戻さない）。
// - 解除の見込みを過ぎた後に、同じ枠がまた止まった（MEMORY_MS 以内）なら、前回の保留の 2 倍に延ばす（上限 MAX_BACKOFF_MS。
//   告げられた見込みがそれより長ければ見込みのまま）。Devin の見込みは下限で、試すたびに後ろへずれる（実測 2026-10-21）。
// - 保留の間に別の子が同じ枠で止まった（並べて走っていた）ものは、延ばす回数に数えない（遅い方の見込みに合わせるだけ）。
// - 告げられた時刻を過ぎた直後（MIN_HOLD_MS 以内）に断られたら、時計のずれか解除の遅れとみて MIN_HOLD_MS だけ止める。
//   延ばす回数には数えない。それより古い時刻は取得元が古いので覚えない。
// - 解除時刻が分からない上限は UNKNOWN_HOLD_MS の間だけ止める（再発しても延ばす上限と同じ長さのまま）。通るまで外さないと、
//   振り分けがその枠を選ばないので同じ枠のターンが通らず、上限が解けた後も止まったままになる（2026-10-21）。
// - アカウント全体の枠（5 時間・週。scope: 'account'）の上限は、モデルを問わずそのアカウントの枠として 1 つに記録する
//   （model: null）。同じアカウントの別のモデル（既定のモデルと opus）を、それぞれ止まった枠として並べない。
// - 同じ枠のターンが通ったら、記録ごと消す（延ばす回数も戻る）。そのアカウントのアカウント全体の記録も消す（枠が通った）。
// - 枠のアカウントは、記録する側も引く側も slotAccount で決める（Issue #121）。

export const MIN_HOLD_MS = 60_000;
export const MAX_BACKOFF_MS = 30 * 60_000;
export const MEMORY_MS = 30 * 60_000;
export const UNKNOWN_HOLD_MS = 30 * 60_000;

export const slotKey = (backend, model, account) => `${backend}\n${model ?? ''}\n${account ?? ''}`;
/**
 * 枠のアカウント。アカウントを持つエージェント（accountable）は会話のアカウント（ログイン中は ''）、持たないエージェントは null。
 * 持たないエージェントの子も、依頼元の会話の Claude のアカウントを継いで走る。その id で記録すると、
 * 振り分け（null で引く）が記録に当たらない
 */
export const slotAccount = (accountable, account) => accountable ? (account ?? '') : null;

export function createSlotLimits({ now = Date.now } = {}) {
  /** key -> { backend, model, account, until: ms, hold: ms, strikes, since, resetsAt, window, scope } */
  const slots = new Map();
  const active = (s, at) => s.until > at;
  /** 今止まっている記録。見込みを過ぎた記録は、延ばすために MEMORY_MS の間だけ残す */
  const live = (key, at) => {
    const s = slots.get(key);
    if (!s) return null;
    if (active(s, at)) return s;
    if (at - s.until > MEMORY_MS) slots.delete(key);
    return null;
  };
  return {
    /**
     * 上限で止まった。resetsAt はエージェントが告げた解除の見込み（ms。分からなければ null）。window は止まった枠の名前、
     * scope: 'account' はアカウント全体の枠（モデルを問わず止める）。
     * 告げられた時刻が MIN_HOLD_MS より前に過ぎている（取得元が古い）なら覚えない。記録した枠を返す
     */
    record({ backend, model = null, account = null, resetsAt = null, window = null, scope = null }) {
      const at = now();
      const told = Number.isFinite(resetsAt) ? resetsAt : null;
      const passed = told != null && told <= at;
      if (passed && at - told > MIN_HOLD_MS) return null;
      const wide = scope === 'account';
      const key = slotKey(backend, wide ? null : model, account);
      const prev = slots.get(key);
      const base = { backend, model: wide ? null : model ?? null, account: account ?? null, resetsAt: told, window: window ?? null, scope: wide ? 'account' : null };
      // 解除時刻が分からない上限の、最低の保留
      const floor = told == null ? UNKNOWN_HOLD_MS : MIN_HOLD_MS;
      let next;
      if (passed) {
        // 解除の直後の断り。覚えている保留があれば延ばす回数と長さはそのままで、終わりだけを後ろへ
        next = prev && at - prev.until <= MEMORY_MS
          ? { ...prev, resetsAt: active(prev, at) ? prev.resetsAt : null, until: Math.max(prev.until, at + MIN_HOLD_MS) }
          : { ...base, resetsAt: null, until: at + MIN_HOLD_MS, hold: MIN_HOLD_MS, strikes: 0, since: at, uncounted: true };
      } else if (prev && active(prev, at)) {
        // 保留の間に別の子も同じ枠で止まった。遅い方に合わせる（延ばす回数は増やさない）。
        // 解除時刻の分からない保留の後に見込みが届いたら、見込みの方を使う
        const until = told != null && prev.resetsAt == null ? Math.max(told, at + MIN_HOLD_MS) : Math.max(prev.until, told ?? 0, at + floor);
        // 既定のモデルの枠（model: null）はアカウント全体の枠と同じ鍵なので、止まっている間はアカウント全体のまま
        next = { ...base, resetsAt: told ?? prev.resetsAt, window: base.window ?? prev.window, scope: base.scope ?? prev.scope, until, hold: until - prev.since, strikes: prev.strikes, since: prev.since };
      } else {
        // 見込みを過ぎて（または初めて）止まった。過ぎてから MEMORY_MS 以内の再発は、前回の保留の 2 倍に延ばす
        const again = prev && !prev.uncounted && at - prev.until <= MEMORY_MS;
        const strikes = again ? prev.strikes + 1 : 0;
        const backoff = again ? Math.min(Math.max(prev.hold, floor) * 2, MAX_BACKOFF_MS) : floor;
        const until = Math.max(told ?? 0, at + backoff);
        next = { ...base, until, hold: until - at, strikes, since: at };
      }
      slots.set(key, next);
      return { ...next };
    },
    /** 同じ枠のターンが通った。記録ごと消す。そのアカウントのアカウント全体の枠の記録も消す */
    clear(backend, model, account) {
      slots.delete(slotKey(backend, model, account));
      const wide = slotKey(backend, null, account);
      if (slots.get(wide)?.scope === 'account') slots.delete(wide);
    },
    /**
     * 今止まっている枠の記録。止まっていなければ null。
     * モデルの枠と、そのアカウントのアカウント全体の枠のうち、解除の遅い方
     */
    get(backend, model, account) {
      const at = now();
      const own = live(slotKey(backend, model, account), at);
      const wide = live(slotKey(backend, null, account), at);
      const pick = [own, wide?.scope === 'account' ? wide : null].filter(Boolean).sort((a, b) => b.until - a.until)[0];
      return pick ? { ...pick } : null;
    },
    /** 今止まっている枠の一覧（backend を渡せばそのエージェントの分だけ） */
    list(backend = null) {
      const at = now(), out = [];
      for (const key of [...slots.keys()]) {
        const s = live(key, at);
        if (s && (backend == null || s.backend === backend)) out.push({ ...s });
      }
      return out;
    },
  };
}
