// デスクトップの「ページ」で選んでいるワークスペース（Plus の tenant）を、この PC に覚えておく。
// 次の起動でも同じ所を開くためのもので、秘密ではない（tenant の id とログインした人の uid だけ）。
// uid を一緒に持つのは、ログインし直して別のアカウントになったときに、前の人の選びを使わず個人に戻すため。
// 壊れたファイル・読めないファイルは「選んでいない」として扱う（個人に戻るだけで、止めない）。
import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {object} o
 * @param {string} [o.file] 保管するファイル（JSON。dataDir の下）。無ければ、この起動の間だけ覚える
 * @returns {{ get: (uid: string) => string | undefined, set: (uid: string, tenantId: string | undefined) => void }}
 */
export function createWorkspaceSelection({ file }) {
  let cache; // { uid, tenantId } | null（ファイルを読んだあとの値。undefined は未読）

  function load() {
    if (cache !== undefined) return cache;
    if (!file) { cache = null; return cache; }
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      cache = typeof raw?.uid === 'string' && typeof raw?.tenantId === 'string' && raw.uid && raw.tenantId
        ? { uid: raw.uid, tenantId: raw.tenantId } : null;
    } catch { cache = null; }
    return cache;
  }

  function save(value) {
    cache = value;
    if (!file) return;
    try {
      if (!value) { fs.rmSync(file, { force: true }); return; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, ...value }) + '\n', 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* 保管できなくても、この起動の間は選びを覚えている */ }
  }

  return {
    /** その人が選んでいる tenant の id。選んでいないときは undefined。別の人の選びが残っていたら消して個人に戻す */
    get(uid) {
      const saved = load();
      if (!saved) return undefined;
      if (saved.uid === uid) return saved.tenantId;
      save(null);
      return undefined;
    },
    /** tenantId が空なら選びを消す（個人に戻す） */
    set(uid, tenantId) { save(tenantId ? { uid, tenantId } : null); },
  };
}
