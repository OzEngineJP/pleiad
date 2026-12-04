// cwd の git の本体のフォルダーを、短い間だけ覚える（core/secrets.mjs の placesOf が使う）。
//
// 秘密情報と変数を渡す場所の判定は、ターンの始まり・pleiad_shell のコマンドのたびに envFor → placesOf → repoInfo で
// `git rev-parse` を 1 本起こして cwd のリポジトリを調べていた（Windows は子プロセスの起動が主スレッドを止める。1 回 約 20 ms、
// 本番の 60 秒で 9 回）。答え（どのリポジトリの中か）はほぼ変わらないので、場所ごとに覚えて使い回す。
//
// 覚えた値を捨てる条件（古くならない側へ倒す）:
//   - 見つかった答え: foundMs（5 分）が経つ・リポジトリのルートか git のフォルダーが無くなった（消した・移した・prune した）
//   - 見つからなかった答え（git 管理外・git が使えない・場所が BUSY/REST）: missMs（30 秒）。git init はすぐ拾い、
//     git が使えない間の null を長く握らない
//   - lookup が投げたら覚えない（次の呼び出しで引き直す）
// 外れても起きるのは「リポジトリ単位で付けた使い道の効きが、最大 foundMs 遅れる」ことだけ（値そのものは毎回 envFor が引き直す）。
import fs from 'node:fs/promises';

const DEFAULT_FOUND_MS = 5 * 60_000;
const DEFAULT_MISS_MS = 30_000;

const slash = (p) => String(p ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
const pathExists = (p) => fs.access(p).then(() => true, () => false);

/** repoInfo の答え → 元のリポジトリのフォルダー（worktree なら共有の本体。無ければ null）。core/secrets.mjs の repoRoot の約束 */
export function mainFolderOf(info) {
  if (!info) return null;
  return info.commonDir.endsWith('/.git') ? info.commonDir.slice(0, -5) : info.root;
}

/**
 * lookup(cwd) は core/git-info.mjs の repoInfo（{ root, gitDir, commonDir, linked } か null）。
 * get(cwd) は同じ形を返し、root(cwd) は mainFolderOf の答えを返す。同じ場所への同時の呼び出しは 1 回の lookup を分け合う
 */
export function createRepoRootMemo({ lookup, exists = pathExists, now = Date.now, foundMs = DEFAULT_FOUND_MS, missMs = DEFAULT_MISS_MS, maxEntries = 128 } = {}) {
  const entries = new Map();   // 場所 → { at, value }
  const inflight = new Map();  // 場所 → Promise<value>

  async function fresh(entry) {
    if (!entry) return false;
    const age = now() - entry.at;
    if (!entry.value) return age < missMs;
    return age < foundMs && await exists(entry.value.root) && await exists(entry.value.gitDir);
  }

  async function get(cwd) {
    const key = slash(cwd);
    if (!key) return lookup(cwd);
    const hit = entries.get(key);
    if (await fresh(hit)) return hit.value;
    entries.delete(key);
    if (!inflight.has(key)) {
      const startedAt = now();
      inflight.set(key, Promise.resolve().then(() => lookup(cwd)).then((value) => {
        entries.set(key, { at: startedAt, value: value ?? null });
        while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
        return value ?? null;
      }).finally(() => inflight.delete(key)));
    }
    return inflight.get(key);
  }

  return {
    get,
    root: async (cwd) => mainFolderOf(await get(cwd)),
    clear() { entries.clear(); },
  };
}
