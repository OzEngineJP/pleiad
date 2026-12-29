// デスクトップで選んでいるワークスペース（Plus の tenant）を、この PC に覚えておく。
// 次の起動でも同じ所を開くためのもので、秘密ではない（tenant の id・種類とログインした人の uid だけ）。
// uid を一緒に持つのは、ログインし直して別のアカウントになったときに、前の人の選びを使わず個人に戻すため。
// 壊れたファイル・読めないファイルは「選んでいない」として扱う（個人に戻るだけで、止めない）。
//
// 選びはページだけでなく、会話・bot にも効く。会話・bot の workspaceId は、個人なら付けない（null）、
// 組織・共有された所なら tenant の id（ブラウザー版の browserWorkspaceKey と同じ決まり。core/remote/browser-workspace.mjs）。
// 種類（kind）は、選んだときと一覧を読んだときに覚える。古い版がこのファイルを書き直すと kind が落ちるが、
// 落ちている間は会話を個人に付け（安全な側）、次に一覧を読んだときに覚え直す。
//
// ワークスペースごとの「前に開いていた会話」も、この PC に覚える（createLastConversations）。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { replaceFileSync } from '../schema-migration.mjs';
import { recordWorkspace, storedWorkspace, tenantWorkspace } from '../../web/workspace-key.mjs';

const KINDS = new Set(['personal', 'organization']);
/** その所で作る会話・bot の workspaceId（自分の個人は null。組織と、guest として入っている所は tenant の id） */
export const conversationWorkspaceOfTenant = tenant => storedWorkspace(tenantWorkspace(tenant));

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** One file per deletion, shared by the screen and the AI's relay. No page text. */
export function deletedPageLinks(dataDir) {
  if (!dataDir) return new Map();
  const file = key => path.join(dataDir, 'plus-deleted-links', createHash('sha256').update(key).digest('hex') + '.json');
  return {
    get: key => readJson(file(key)),
    set: (key, value) => {
      writeJson(file(key), value);
      if (!readJson(file(key))) throw new Error('Cannot keep deleted page link');
    },
    delete: key => writeJson(file(key), null),
  };
}

function writeJson(file, value) {
  try {
    if (!value) { fs.rmSync(file, { force: true }); return; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    replaceFileSync(file, JSON.stringify(value) + '\n');
  } catch (error) {
    console.warn(`workspace: cannot update ${path.basename(file)} (${error.code ?? error.name})`);
  }
}

/**
 * @param {object} o
 * @param {string} [o.file] 保管するファイル（JSON。dataDir の下）。無ければ、この起動の間だけ覚える
 */
export function createWorkspaceSelection({ file }) {
  let cache; // { uid, tenantId, kind? } | null（ファイルを読んだあとの値。undefined は未読）

  function load() {
    if (cache !== undefined) return cache;
    const raw = file ? readJson(file) : null;
    cache = typeof raw?.uid === 'string' && typeof raw?.tenantId === 'string' && raw.uid && raw.tenantId
      ? { uid: raw.uid, tenantId: raw.tenantId, ...(KINDS.has(raw.kind) ? { kind: raw.kind } : {}) } : null;
    return cache;
  }

  function save(value) {
    cache = value;
    if (file) writeJson(file, value ? { version: 1, ...value } : null);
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
    /** tenantId が空なら選びを消す（個人に戻す）。kind は 'personal' | 'organization'（分からなければ省く） */
    set(uid, tenantId, kind) { save(tenantId ? { uid, tenantId, ...(KINDS.has(kind) ? { kind } : {}) } : null); },
    /** 一覧で分かった種類を覚える（選んでいる所のときだけ。同じなら書かない） */
    learn(uid, tenantId, kind) {
      const saved = load();
      if (!saved || saved.uid !== uid || saved.tenantId !== tenantId || !KINDS.has(kind) || saved.kind === kind) return;
      save({ ...saved, kind });
    },
    /** 種類がまだ分からない（古い版が書き直した）か */
    unknownKind(uid) { const saved = load(); return Boolean(saved && saved.uid === uid && !saved.kind); },
    /**
     * 会話・bot に付けるワークスペース。組織・共有された所なら tenant の id、
     * 個人（選んでいない・個人を選んでいる・別の人の選び・種類が分からない）なら null
     */
    conversationWorkspace(uid) {
      const saved = load();
      return saved && uid && saved.uid === uid && saved.kind === 'organization' ? saved.tenantId : null;
    },
  };
}

/**
 * ワークスペースごとの、前に開いていた会話（workspace-last.json）。鍵は会話の workspaceId（個人は 'personal'）。
 * ファイルが壊れていても止めない（前の会話を戻さないだけ）。消した会話の id が残っていても、画面は無い会話として扱う。
 * @param {object} o
 * @param {string} [o.file]
 */
export function createLastConversations({ file }) {
  let cache; // Map<key, sessionId>
  const keyOf = workspaceId => recordWorkspace({ workspaceId });

  function load() {
    if (cache) return cache;
    const raw = file ? readJson(file) : null;
    cache = new Map(Object.entries(raw?.last && typeof raw.last === 'object' ? raw.last : {})
      .filter(([key, id]) => key && typeof id === 'string' && id));
    return cache;
  }
  const save = () => { if (file) writeJson(file, { version: 1, last: Object.fromEntries(load()) }); };

  return {
    /** そのワークスペースで前に開いていた会話の id。無ければ null */
    get(workspaceId) { return load().get(keyOf(workspaceId)) ?? null; },
    /** そのワークスペースで今開いている会話を覚える。同じなら書かない */
    set(workspaceId, sessionId) {
      if (typeof sessionId !== 'string' || !sessionId) return;
      const key = keyOf(workspaceId);
      if (load().get(key) === sessionId) return;
      load().set(key, sessionId);
      save();
    },
    /** 消した会話を、どのワークスペースの前の会話からも外す */
    forget(sessionId) {
      let changed = false;
      for (const [key, id] of load()) if (id === sessionId) { load().delete(key); changed = true; }
      if (changed) save();
    },
  };
}
