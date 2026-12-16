// PR ごとのリリースノート断片（releases/unreleased/*.json）の検査と集約。
// 断片は、利用者に見える変更なら { section, items }（items は 1〜2 行）、見えない変更なら { visible: false } だけ。
import fs from 'node:fs';
import path from 'node:path';

export const UNRELEASED_DIR = 'releases/unreleased';
export const FRAGMENT_NAME_RE = /^[a-z0-9][a-z0-9-]*\.json$/;

const SHIPPING_ROOTS = [
  'core/', 'web/', 'desktop/', 'mobile/', 'relay/', 'bin/', 'packages/', 'skills/', 'build/', 'assets/',
];
const SHIPPING_FILES = new Set([
  'package.json', 'package-lock.json', 'vite.config.mjs', 'tsconfig.web.json',
  'electron-builder.yml', 'electron-builder.release.cjs', 'electron-builder.store.cjs',
  'LICENSE', 'NOTICE',
]);

/** デスクトップ/モバイル/サーバーの配布物に入るか、その形を変えるファイルか。docs・tests・.github・開発手順だけの変更では出さない */
export function isShippingPath(file) {
  const rel = String(file).replace(/\\/g, '/').replace(/^\.\//, '');
  return SHIPPING_FILES.has(rel) || SHIPPING_ROOTS.some((root) => rel.startsWith(root));
}

export function isPackageManifestOnlyChange(files) {
  const relFiles = (files ?? []).map((file) => String(file).replace(/\\/g, '/').replace(/^\.\//, ''));
  return relFiles.length > 0 && relFiles.every((file) => /(?:^|\/)package(?:-lock)?\.json$/.test(file));
}

/** 断片 1 件の検査。file はエラーの文言に使う名前。 */
export function validateFragment(file, text) {
  const errors = [];
  const base = path.posix.basename(file);
  if (!FRAGMENT_NAME_RE.test(base)) errors.push(`${file}: ファイル名は英小文字・数字・ハイフンの <名前>.json にする`);
  let data;
  try { data = JSON.parse(text); } catch (e) { return [...errors, `${file}: JSON として読めない: ${e.message}`]; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [...errors, `${file}: オブジェクトにする`];
  const keys = Object.keys(data);
  if (data.visible === false) {
    if (keys.length !== 1) errors.push(`${file}: visible:false の断片は visible だけにする（利用者向けの文は書かない）`);
    return errors;
  }
  if (keys.some((k) => !['section', 'items'].includes(k)) || keys.length !== 2) errors.push(`${file}: section と items の 2 つだけにする（見えない変更なら { "visible": false }）`);
  if (typeof data.section !== 'string' || !data.section.trim() || /[\r\n]/.test(data.section)) errors.push(`${file}: section は 1 行の見出しにする`);
  else if ([...data.section].length > 40) errors.push(`${file}: section は 40 字以内にする`);
  if (!Array.isArray(data.items) || data.items.length < 1 || data.items.length > 2) errors.push(`${file}: items は 1〜2 行にする`);
  else for (const [i, item] of data.items.entries()) {
    if (typeof item !== 'string' || !item.trim() || /[\r\n]/.test(item)) errors.push(`${file}: items[${i}] は空でない 1 行にする`);
  }
  return errors;
}

export function listFragmentFiles(root) {
  const dir = path.join(root, ...UNRELEASED_DIR.split('/'));
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .map((e) => `${UNRELEASED_DIR}/${e.name}`)
    .sort((a, b) => a.localeCompare(b, 'en'));
}

/** root の下の断片を全部読む。{ fragments, errors }。fragments はファイル名順。 */
export function readFragments(root) {
  const errors = [];
  const fragments = [];
  for (const rel of listFragmentFiles(root)) {
    const abs = path.join(root, ...rel.split('/'));
    const text = fs.readFileSync(abs, 'utf8');
    const errs = validateFragment(rel, text);
    errors.push(...errs);
    if (!errs.length) fragments.push({ file: rel, ...JSON.parse(text) });
  }
  return { fragments, errors };
}

/** 断片から releases/<version>.json の形を組み立てる。見える断片が無ければ「見える変更なし」の 1 行にする */
export function aggregateNotes({ version, date, fragments }) {
  const sections = [];
  const byTitle = new Map();
  const seenItems = new Set();
  for (const f of fragments ?? []) {
    if (f.visible === false) continue;
    if (f.items.every(item => seenItems.has(item))) continue;
    let section = byTitle.get(f.section);
    if (!section) {
      section = { title: f.section, items: [] };
      byTitle.set(f.section, section);
      sections.push(section);
    }
    for (const item of f.items) if (!seenItems.has(item)) { seenItems.add(item); section.items.push(item); }
  }
  if (!sections.length) return { version, date, title: '内部の改善', sections: [{ title: '内部の改善', items: ['この版に利用者に見える変更はありません。'] }] };
  const names = sections.map((s) => s.title);
  const subject = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]}と${names[1]}` : `${names[0]}と${names[1]}など`;
  return { version, date, title: `${subject}を変えた`, sections };
}
