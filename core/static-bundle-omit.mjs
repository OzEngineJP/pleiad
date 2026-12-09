// Plus へ配る静的な束（GET /static-bundle。core/static-bundle.mjs）から外すものを決める。
// 配る範囲そのもの（core/published-web.mjs の publishedWebFile。ふつうのホスト・リモートの静的ファイルの口）は変えない。
// 束は端末が丸ごと保存して読むので、画面が読まないものを入れると、読まれないまま毎回の転送を重くする。
//
//   1. Vite が束ねた web/ の元ファイル（web/generated/bundled-sources.json。vite.config.mjs が出す）のうち、
//      画面が元のファイルとしては読まないもの。束ねた中身は web/generated/assets/ の chunk が持つので、元のファイルは二重になる。
//      「読む」は、HTML の入口と、Vite が束ねていないファイル（配布物のまま画面が読む）から、
//      import・script・link・URL の文字列でたどれること。束ねたものだけを外す候補にするので、束ねていないファイルは何も外れない。
//   2. 画面が読まない辞書（web/i18n-namespaces.mjs に無い名前空間。agent・server・desktop は core・desktop・CLI がディスクから読む）。
//   3. 外す一覧そのもの（bundled-sources.json）。
import path from 'node:path';
import { NAMESPACES } from '../web/i18n-namespaces.mjs';

export const BUNDLED_SOURCES = '/generated/bundled-sources.json';
export const RELEASE_INFO_FULL = '/release-info-full.json';

// import / export … from、import('…')、import '…'、new URL('…', import.meta.url)、new Worker('…')、<script src>・<link href>、
// '/x.mjs' や './x.mjs' の形の文字列。テンプレートリテラルは、変数を含まない文字列だけを読む
const REFERENCE = /(?:import|export)\s[^'"`;]*?from\s*['"`]([^'"`$]+)['"`]|import\s*['"`]([^'"`$]+)['"`]|import\(\s*['"`]([^'"`$]+)['"`]\s*\)|new\s+URL\(\s*['"`]([^'"`$]+)['"`]\s*,\s*import\.meta\.url|new\s+(?:Shared)?Worker\(\s*['"`]([^'"`$]+)['"`]|(?:src|href)=["']([^"']+)["']|['"`](\.{0,2}\/[A-Za-z0-9_./-]+\.(?:mjs|js|css|json|html|svg))['"`]/g;
const CSS_URL = /url\(\s*['"]?([^'")]+)['"]?\s*\)/g;
const TEXT = /\.(?:mjs|js|html|css)$/;
const LOCALE = /^\/locales\/[^/]+\/([^/]+)\.json$/;
const EXTERNAL = /^(?:https?:|data:|blob:|#|\/\/)/;

/** 本文から、ほかのファイルを指す参照を URL パス（/x.mjs。/_pleiad/assets/ は / へ読み替える）にして集める。p は参照元の URL パス */
export function referenceTargets(p, body) {
  const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
  const out = new Set();
  const add = spec => {
    if (!spec || EXTERNAL.test(spec)) return;
    const joined = spec.startsWith('/') ? spec : path.posix.join(path.posix.dirname(p), spec);
    out.add(joined.split(/[?#]/)[0].replace(/^\/_pleiad\/assets\//, '/'));
  };
  for (const m of text.matchAll(REFERENCE)) add(m.slice(1).find(Boolean));
  if (p.endsWith('.css')) for (const m of text.matchAll(CSS_URL)) add(m[1]);
  return out;
}

/** files: [{ path, body }]。束の中のファイル同士の参照（束に無いものへの参照は数えない） */
function referenceGraph(files) {
  const served = new Set(files.map(f => f.path));
  const edges = new Map(files.map(f => [f.path, TEXT.test(f.path) ? new Set([...referenceTargets(f.path, f.body)].filter(t => served.has(t))) : new Set()]));
  return { served, edges };
}

function reachableFrom(edges, roots) {
  const reached = new Set();
  const stack = [...roots];
  while (stack.length) {
    const p = stack.pop();
    if (reached.has(p)) continue;
    reached.add(p);
    stack.push(...edges.get(p));
  }
  return reached;
}

/**
 * 束ねた元ファイルのうち、画面が元のファイルとして読まないものの URL パス。
 * files: [{ path, body }]（束に入れるもの全部）、bundled: web/ からの相対パスの一覧（bundled-sources.json）
 */
export function unreadBundledSources(files, bundled) {
  const sources = new Set(bundled.map(rel => `/${rel}`));
  const { served, edges } = referenceGraph(files);
  // 入口: HTML と、Vite が束ねていないファイル。ここからたどれない束ねた元ファイルが「誰も読まない」もの
  const reached = reachableFrom(edges, [...served].filter(p => p.endsWith('.html') || !sources.has(p)));
  return [...sources].filter(p => served.has(p) && !reached.has(p)).sort();
}

/** HTML の入口からたどれないファイル（束ねた元ファイルに限らない。配って読む人が居ないもの）の URL パス。試験が増え方を見張る */
export function unreadServedFiles(files) {
  const { served, edges } = referenceGraph(files);
  const reached = reachableFrom(edges, [...served].filter(p => p.endsWith('.html')));
  return [...served].filter(p => !reached.has(p)).sort();
}

/** 画面が読まない辞書（web/locales/<言語>/<名前空間>.json のうち、名前空間が画面のものではないもの）の URL パス */
export function unusedDictionaries(files) {
  return files.map(f => f.path).filter(p => {
    const ns = LOCALE.exec(p)?.[1];
    return ns !== undefined && !NAMESPACES.includes(ns);
  }).sort();
}

/** 束から外すものの URL パス（createStaticBundle の omit に渡す） */
export function omitFromBundle(files) {
  const list = files.find(f => f.path === BUNDLED_SOURCES);
  let bundled = [];
  try { bundled = JSON.parse(String(list?.body ?? '[]')); } catch { bundled = []; }
  return new Set([
    ...(list ? [BUNDLED_SOURCES] : []),
    ...(files.some(f => f.path === RELEASE_INFO_FULL) ? [RELEASE_INFO_FULL] : []),
    ...unreadBundledSources(files, bundled),
    ...unusedDictionaries(files),
  ]);
}
