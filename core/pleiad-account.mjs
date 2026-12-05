// Pleiad の指示・Skills の「小さな状態ファイル」の置き場。層ごとに 1 つのフォルダーに、名前（instructions・skills）ごとの JSON を持つ。
//
//   アカウントの層  <data>/skills/.account/<名前>.json   Plus の同期（skills/pleiad）がほかの PC へ運ぶ（core/plus/sync/targets.mjs）
//   この PC の層    <data>/skills-host/.state/<名前>.json   同期の置き場の外。この PC だけ
//
// 同期に乗せる状態を設定の同期（settings/<key>）でなくファイルにしたのは、設定の同期が guarded の設定（Pleiad の指示・Skills の変更は
// 関所を緩める）を運べない決まり（core/ops/registry.mjs の sync: false）のため。ファイルなら、運ぶかは置き場で決まり、書く口は 1 つ（この
// モジュールを呼ぶ操作。AI からは承認カードを通る）に絞れる。前の版も <data>/skills/ の下をそのまま運ぶので、増えたファイルで壊れない。
// 読めない・形の違うファイルは「無い」として読む（上書きするのは次の保存のときだけ）。ただし JSON として読めて version が 1 でないもの
// （新しい版の Pleiad が書いたもの）は、読まず・上書きもしない（保存は断る。古い版で新しい版の状態を壊さない）。書くのは 1 つずつの列に並べる。
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from './atomic-file.mjs';
import { t } from './i18n.mjs';
import { inFolder, normalizeFolder } from './secrets.mjs';

/**
 * 渡す場所 places（'all'・未指定 か { folders }）に、作業場所 cwd が当たるか。
 * cwd は作業場所のフォルダー 1 つか、その候補の並び（cwd そのものと git の本体のフォルダー。秘密情報の placesOf と同じ。
 * worktree の会話が、本体のフォルダーに絞った Skill・指示に当たる）。どれかが選んだフォルダーの中なら当たる。
 * cwd が分からない（null・空）ときは、全部の場所に渡すものだけが当たる（絞った項目は、どのフォルダーか分からない会話へは渡さない）
 */
export function placesMatch(places, cwd) {
  if (places === undefined || places === null || places === 'all') return true;
  const dirs = (Array.isArray(cwd) ? cwd : [cwd]).map((c) => (c ? normalizeFolder(c) : null)).filter(Boolean);
  return Array.isArray(places.folders) && places.folders.some((f) => dirs.some((dir) => inFolder(dir, f)));
}

/** 状態ファイル 1 つの上限（これを超えたら無いものとして読む） */
export const STATE_LIMIT_BYTES = 256 * 1024;
const NAME_RX = /^[a-z][a-z-]{0,31}$/;

const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** dir の下の状態ファイルの口。読む・直列に更新する */
export function createStateFiles(dir) {
  let queue = Promise.resolve();
  const file = (name) => {
    if (!NAME_RX.test(name)) throw new Error('bad state name');
    return path.join(dir, `${name}.json`);
  };
  /** { value: 読めた中身 | null, newer: 別の版（version が 1 でない）のファイルか } */
  async function inspect(name) {
    const p = file(name);
    const st = await fs.lstat(p).catch(() => null);
    if (!st?.isFile() || st.size > STATE_LIMIT_BYTES) return { value: null, newer: false };
    try {
      const value = JSON.parse(await fs.readFile(p, 'utf8'));
      if (!record(value)) return { value: null, newer: false };
      return value.version === 1 ? { value, newer: false } : { value: null, newer: true };
    } catch { return { value: null, newer: false }; }
  }
  const read = async (name) => (await inspect(name)).value;
  /** fn(今の中身 | null) の戻りを書く。undefined を返せば書かない。戻りは書いた値。別の版のファイルは読むだけで、上書きしない（投げる） */
  function update(name, fn) {
    const next = queue.catch(() => {}).then(async () => {
      const cur = await inspect(name);
      if (cur.newer) throw Object.assign(new Error(t('plySkills.stateVersion')), { code: 'INVALID' });
      const value = await fn(cur.value);
      if (value === undefined) return null;
      await fs.mkdir(dir, { recursive: true });
      await writeAtomic(file(name), JSON.stringify({ version: 1, ...value }, null, 2));
      return value;
    });
    queue = next;
    return next;
  }
  return { dir, read: (name) => queue.catch(() => {}).then(() => read(name)), update };
}

/** データ置き場 dataDir の、アカウントの層・この PC の層の状態ファイルの口 */
export function createLayerFiles(dataDir) {
  return {
    account: createStateFiles(path.join(dataDir, 'skills', '.account')),
    host: createStateFiles(path.join(dataDir, 'skills-host', '.state')),
  };
}
