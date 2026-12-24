// 入力欄の「/」の候補を、読めたものから順に受け取る（core の slashSkills の progressive。core/skills-progressive.mjs）。
//
// 返すのは非同期のイテレーター。1 回ごとに { from, skills, read, total, done } が届く。
//   from が 0 なら、持っている分を捨ててこの skills に置き換える。そうでなければ from 件目からの続き
//   read / total は SKILL.md を読んだ数と読むものの数（棒の割合）
// 最初の 1 件が読める（か読み終わる）まで最初の呼び出しが待ち、続きは増えるか進みが変わるまで待つ（ロングポーリング）。
// ほかの画面の探索と重なって SCAN_BUSY が返ったら、最初の呼び出しだけ少し待って引き直す（web/channels/feed-skills.mjs と同じ）。
// current: 受け取る側がまだ要るか（画面が替わった・閉じたら false）。待った後に確かめ、要らなくなっていたら、次の呼び出しも引き直しもせずに止める
//   （要らない探索を始めさせない）

// 別画面の探索（SCAN_BUSY）が終わるまでの再試行の間隔と回数
const BUSY = { limit: 15, waitMs: 200 }; // wait: 別の画面の探索が終わらない間だけ待つ、回数に上限のある再試行（来ないかもしれない相手への期限）

/**
 * @param {(op: string, args: object) => Promise<any>} request
 * @param {{ cwd?: string, backend?: string, hostId?: string, sessionId?: string, retries?: number, waitMs?: number, current?: () => boolean }} [o]
 */
export async function* streamSkills(request, { cwd, backend, hostId, sessionId, retries = BUSY.limit, waitMs = BUSY.waitMs, current = () => true } = {}) {
  // hostId・sessionId は宛先（web/host-router.mjs）。ほかのホスト（WSL など）の会話は、そのホストのスキルを読む
  const base = { ...(cwd ? { cwd } : {}), ...(backend ? { backend } : {}), ...(hostId ? { hostId } : {}), ...(sessionId ? { sessionId } : {}), progressive: true };
  let scan, after = 0, gen;
  for (;;) {
    let got;
    for (let i = 0; ; i++) {
      if (!current()) return;
      try {
        got = await request('slashSkills', { ...base, ...(scan ? { scan, after, ...(Number.isInteger(gen) ? { gen } : {}) } : {}) });
        break;
      } catch (e) {
        if (!current()) return;
        if (scan || e?.code !== 'SCAN_BUSY' || i >= retries) throw e;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
    if (!current()) return;
    // 古い core（progressive を知らない）は配列をそのまま返す。1 回で全部届いたものとして扱う
    if (Array.isArray(got)) { yield { from: 0, skills: got, read: got.length, total: got.length, done: true }; return; }
    const skills = Array.isArray(got?.skills) ? got.skills : [];
    const from = Number.isInteger(got?.from) ? got.from : 0;
    scan = got?.scan;
    gen = Number.isInteger(got?.gen) ? got.gen : undefined;
    after = from + skills.length;
    const done = got?.done === true || !scan;
    yield { from, skills, read: Number(got?.read) || 0, total: Number(got?.total) || 0, done };
    if (done) return;
  }
}
