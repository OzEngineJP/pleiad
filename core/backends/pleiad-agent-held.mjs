// Pleiad Agent の CLI（`pleiad-agent stdio`）を保持役（core/holder/）の子に載せる口。保持役・付け直しの仕組みは acp-held.mjs と同じで、
// ここは「子の出力の 1 行 1 フレームを、pleiad-agent の readFrames がそのまま読める塊の列にする」ところだけを持つ。
//   新しいターン: 保持役が子の出力を全部 begin の onLine へ流す（再生は無い）
//   付け直し: 印（turn）から ack までの行は履歴（state.replay が true）。その後は続き（false）。履歴を読み終えたら onHistory を 1 回呼ぶ
//     （答えていない承認の出し直しと model.retry は、そこで出す。core/backends/pleiad-agent.mjs）
// 行は、読み手が 1 つ処理し終えてから ack する（onLine の約束を、次の塊を取りに来たときに果たす）。
import { ADOPT_TURN_MARK } from '../adopt.mjs';

/** 切り替えの名前（acp-held.mjs の acpHeldEnabled。既定は実行場所の置き場があるとき on） */
export const HOLDER_ENV = 'PLEIAD_AGENT_HOLDER';
/** 保持役の子の id の頭（ACP の子は acp- で始まる。Devin・Grok・agy とは頭で見分ける） */
export const CHILD_PREFIX = 'acp-pa-';

/** 付け直しの記録のうち、履歴として再生される行の数（acp-held.mjs の pump と同じ範囲: 印から ack まで） */
export function historyLines(source) {
  const mark = source.state.marks?.[ADOPT_TURN_MARK];
  if (!Number.isInteger(mark)) throw new Error('pleiad-agent: the record has no turn mark');
  const acked = Math.max(mark - 1, source.state.acked ?? 0);
  return acked >= mark ? acked - mark + 1 : 0;
}

/**
 * 保持役の子の出力を、readFrames に渡せる塊（Buffer）の非同期の列にする。呼んだ時点で読みを始める。
 * history: 履歴の行数（付け直し）か null（新しいターン）。state.replay は、いま渡した塊が履歴かどうか（読み手が処理の間に見る）。
 * 子が終わった（proc の close）後、残りを渡し終えたら列も終わる。読み手が途中でやめたら、待たせていた行はすべて果たす
 */
export function heldChunks(held, proc, { history = null, onHistory = async () => {}, state }) {
  const queue = [];
  let wake = null, closed = false, done = false, remaining = history ?? -1, last = null;
  const poke = () => { const resume = wake; wake = null; resume?.(); };
  proc.once('close', () => { closed = true; poke(); });
  held.begin({
    // 保持役が付け直しで渡し直す控え（redelivered）は、pleiad-agent のフレームには無い。読み手が終わった後の行は待たせない
    onLine: (line, opts) => opts?.redelivered || done ? undefined : new Promise(release => {
      queue.push({ line, replay: Boolean(opts?.replay), release });
      poke();
    }),
  });
  return (async function* chunks() {
    try {
      for (;;) {
        last?.release();
        last = null;
        if (remaining === 0) {
          // 履歴を読み終えた（履歴が空なら最初に）。ここから先は続き
          remaining = -1;
          state.replay = false;
          await onHistory();
        }
        while (!queue.length) {
          if (closed) return;
          await new Promise(resolve => { wake = resolve; });
        }
        last = queue.shift();
        if (last.replay) remaining--;
        state.replay = last.replay;
        yield Buffer.from(last.line + '\n');
      }
    } finally {
      done = true;
      last?.release();
      for (const item of queue) item.release();
    }
  })();
}
