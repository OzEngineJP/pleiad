// PR ごとのリリースノート断片（releases/unreleased/*.json）の検査と集約。
// 断片は、利用者に見える変更なら { title, section, items }（items は 1〜2 行）、見えない変更なら { visible: false } だけ。
// 公開の集約では、title の無い昔の断片と昔の section 名も読む。新しい断片の title と 3 つの分類は tests/lint-release-notes.mjs が確かめる。
import fs from 'node:fs';
import path from 'node:path';

export const UNRELEASED_DIR = 'releases/unreleased';
export const FRAGMENT_NAME_RE = /^[a-z0-9][a-z0-9-]*\.json$/;
export const RELEASE_SECTIONS = ['新機能', '改善', '不具合の修正'];
export const NEW_FRAGMENT_EXAMPLE = '{ "title": "音声入力を止めた後のカーソル位置を修正", "section": "不具合の修正", "items": ["利用者向けの説明"] }';
const SECTION_TITLE_NAMES = new Set([...RELEASE_SECTIONS, '修正', '変更']);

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

/** package.json で「依存の欄」とみなす欄。これ以外（bin・main・build・version・scripts など）が変わると出荷物の変更になる */
export const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides'];

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}

function withoutDependencyFields(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
  const rest = { ...data };
  for (const field of DEPENDENCY_FIELDS) delete rest[field];
  return canonicalJson(rest);
}

/**
 * 変更が「依存の欄だけ」か。package-lock.json は免除、package.json は DEPENDENCY_FIELDS を除いた残りが base と head で同じときだけ免除する。
 * read(file, 'base' | 'head') は中身の文字列を返す（無い・読めないときは null か例外）。読めない・壊れた JSON・追加や削除は免除しない。
 */
export function isDependencyOnlyChange(files, read) {
  const relFiles = (files ?? []).map((file) => String(file).replace(/\\/g, '/').replace(/^\.\//, ''));
  if (relFiles.length === 0) return false;
  return relFiles.every((file) => {
    if (/(?:^|\/)package-lock\.json$/.test(file)) return true;
    if (!/(?:^|\/)package\.json$/.test(file)) return false;
    try {
      const before = read(file, 'base');
      const after = read(file, 'head');
      if (typeof before !== 'string' || typeof after !== 'string') return false;
      return withoutDependencyFields(before) === withoutDependencyFields(after);
    } catch {
      return false;
    }
  });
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
  if (keys.some((k) => !['title', 'section', 'items'].includes(k)) || !['section', 'items'].every((k) => k in data)) errors.push(`${file}: section と items を持ち、項目は title・section・items だけにする（見えない変更なら { "visible": false }）`);
  if ('title' in data && typeof data.title !== 'string') errors.push(`${file}: title は文字列にする`);
  if (typeof data.section !== 'string' || !data.section.trim() || /[\r\n]/.test(data.section)) errors.push(`${file}: section は 1 行の見出しにする`);
  else if ([...data.section].length > 40) errors.push(`${file}: section は 40 字以内にする`);
  if (!Array.isArray(data.items) || data.items.length < 1 || data.items.length > 2) errors.push(`${file}: items は 1〜2 行にする`);
  else for (const [i, item] of data.items.entries()) {
    if (typeof item !== 'string' || !item.trim() || /[\r\n]/.test(item)) errors.push(`${file}: items[${i}] は空でない 1 行にする`);
  }
  return errors;
}

/** PR で足された断片の検査。title の必須化と 3 分類は、昔の断片を読む公開側ではなくここで行う */
export function validateNewFragment(file, text) {
  const errors = validateFragment(file, text);
  let data;
  try { data = JSON.parse(text); } catch { return errors; }
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.visible === false) return errors;
  if (!('title' in data)) errors.push(`${file}: title を付ける`);
  else if (typeof data.title === 'string') {
    if (!data.title.trim() || /[\r\n]/.test(data.title)) errors.push(`${file}: title は空でない 1 行にする`);
    else {
      if ([...data.title].length > 40) errors.push(`${file}: title は 40 字以内にする`);
      if (data.title.endsWith('。')) errors.push(`${file}: title の末尾に「。」を付けない`);
      if (SECTION_TITLE_NAMES.has(data.title)) errors.push(`${file}: title は section の名前そのものにしない`);
    }
  }
  if (!RELEASE_SECTIONS.includes(data.section)) errors.push(`${file}: section は「新機能」「改善」「不具合の修正」のどれかにする`);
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

const SECTION_RANK = new Map(RELEASE_SECTIONS.map((name, i) => [name, i]));
const canonicalSection = (name) => (name === '修正' ? '不具合の修正' : name);

/** 断片から releases/<version>.json の形を組み立てる。見える断片が無ければ「見える変更なし」の 1 行にする */
export function aggregateNotes({ version, date, fragments }) {
  const sections = [];
  const byTitle = new Map();
  const seenItems = new Set();
  const included = [];
  for (const f of fragments ?? []) {
    if (f.visible === false) continue;
    if (f.items.every(item => seenItems.has(item))) continue;
    included.push(f);
    const name = canonicalSection(f.section);
    let section = byTitle.get(name);
    if (!section) {
      section = { title: name, items: [] };
      byTitle.set(name, section);
      sections.push(section);
    }
    for (const item of f.items) if (!seenItems.has(item)) { seenItems.add(item); section.items.push(item); }
  }
  if (!sections.length) return { version, date, title: '内部の改善', sections: [{ title: '内部の改善', items: ['この版に利用者に見える変更はありません。'] }] };
  const titled = included.filter((f) => typeof f.title === 'string' && f.title.trim());
  if (titled.length) {
    const rank = (f) => SECTION_RANK.get(canonicalSection(f.section)) ?? RELEASE_SECTIONS.length;
    const chosen = [...titled].sort((a, b) => rank(a) - rank(b))[0];
    const others = included.length - 1;
    return { version, date, title: chosen.title + (others ? ` ほか ${others} 件` : ''), sections };
  }
  const names = sections.map((s) => s.title);
  const title = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]}と${names[1]}` : `${names[0]}と${names[1]}など`;
  return { version, date, title, sections };
}
