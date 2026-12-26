// 状態の見出し（会話の状態の器。正本の kind `heading`）の読み書きと、前の形のファイルから正本へ移す元。
// id は見出しの名前なので、同じ名前は 1 つになる。中身は { icon, order }（relay/items/contract.mjs）と、作った時刻 createdAt（ISO。無いこともある）。
// mirror は、そのワークスペースの写し（core/place/index.mjs の places.of(workspaceId)）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { LIMITS } from '../../../relay/items/contract.mjs';
import { PERSONAL, recordWorkspace } from '../../../web/workspace-key.mjs';

const KIND = 'heading';
const entryOf = ({ icon, createdAt } = {}) => ({
  ...(typeof icon === 'string' && icon ? { icon } : {}),
  ...(typeof createdAt === 'string' && createdAt ? { createdAt } : {}),
});

/** 名前 → { icon?, createdAt? }。空の見出しも全部 */
export const headingEntries = (mirror) => Object.fromEntries(mirror.list(KIND).map(({ id, data }) => [id, entryOf(data)]));

/** 見出しを作る。既にあれば何もしない。使われる前から一覧に出る */
export async function createHeading(mirror, name, now = Date.now()) {
  await mirror.write((m) => (m.get(KIND, name) ? [] : [m.change(KIND, name, { icon: '', order: now, createdAt: new Date(now).toISOString() })]));
}

/** アイコンを決める（空は「なし」）。見出しが無ければ足す @returns {Promise<string|null>} 決めたアイコン */
export async function setHeadingIcon(mirror, name, icon, now = Date.now()) {
  const next = typeof icon === 'string' ? icon.trim() : '';
  await mirror.write((m) => {
    const held = m.get(KIND, name)?.data;
    return held?.icon === next ? [] : [m.change(KIND, name, { ...(held ?? { order: now }), icon: next })];
  });
  return next || null;
}

/**
 * 改名（to が空なら削除）。消すのと足すのを 1 回で書く。from の見出しが無ければ何もしない。
 * 行き先が既にあれば合わせる: アイコンは行き先のもの（無ければ元）、作った時刻と並びは早い方
 */
export async function renameHeading(mirror, from, to) {
  if (from === to) return;
  await mirror.write((m) => {
    const source = m.get(KIND, from)?.data;
    if (!source) return [];
    const gone = m.change(KIND, from, null);
    if (!to) return [gone];
    const held = m.get(KIND, to)?.data;
    const createdAt = [source.createdAt, held?.createdAt].filter(Boolean).sort()[0];
    return [gone, m.change(KIND, to, {
      ...source, ...held,
      icon: held?.icon || source.icon,
      order: held ? Math.min(source.order, held.order) : source.order,
      ...(createdAt ? { createdAt } : {}),
    })];
  });
}

// ── 前の形のファイル ──────────────────────────────────────────────
// statuses.json は個人の平らな表 { [名前]: { icon?, createdAt? } }、statuses.workspaces.json は組織の表 { version: 2, workspaces: { <tenant id>: 表 } }。
// 開発中の版は statuses.json にも後の形を書いた（組織の表は両方を合わせ、同じ名前は statuses.workspaces.json が勝つ）。

const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isWorkspacesForm = (raw) => raw?.version === 2 && isMap(raw.workspaces);

function oldTable(personalFile, organizationFile, workspaceId) {
  const key = recordWorkspace({ workspaceId });
  const split = isWorkspacesForm(personalFile);
  if (key === PERSONAL) return split ? personalFile.workspaces[PERSONAL] : personalFile;
  const tables = [split ? personalFile.workspaces[key] : null, isWorkspacesForm(organizationFile) ? organizationFile.workspaces[key] : null];
  return Object.assign({}, ...tables.filter(isMap));
}

/** 無いか JSON でなければ {}（前の版も空として扱う）。読めないだけなら投げる（見出しを落として移さない） */
async function readJson(file) {
  let text;
  try { text = await fs.readFile(file, 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
  try { return JSON.parse(text); }
  catch { return {}; }
}

/**
 * このワークスペースの見出しを、前の形のファイルから作る。読むだけで、元のファイルは変えない。
 * @param {string} dataDir
 * @param {{ workspaceId?: string|null }} [o] null は個人
 * @returns {Promise<import('../../../relay/items/contract.mjs').Write[]>}
 */
export async function readOld(dataDir, { workspaceId = null } = {}) {
  const table = oldTable(await readJson(path.join(dataDir, 'statuses.json')), await readJson(path.join(dataDir, 'statuses.workspaces.json')), workspaceId);
  if (!isMap(table)) return [];
  return Object.entries(table)
    // 置き場の id にできない長さの名前は移せない（画面と操作からは 60 字まで）
    .filter(([name]) => name.trim() && name.length <= LIMITS.id && !name.includes('\0') && name.isWellFormed())
    .map(([name, value]) => {
      const entry = entryOf(value);
      return { kind: KIND, id: name, base: 0, data: { icon: '', ...entry, order: Date.parse(entry.createdAt ?? '') || 0 } };
    });
}
