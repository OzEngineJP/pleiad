// Chats とページ本文で共有する Markdown の表示。原文は信用せず、葉のテキストと属性を出力時にエスケープする。
import { fileReference, looksLikePath, findWindowsPaths, baseName, dirName, WINDOWS_PATH_SOURCE } from './file-reference.mjs';
import { URL_SOURCE, bareUrl, wholeUrl } from './url-detect.mjs';
import { fileIcon, linkIcon, moreIcon } from './icons.mjs';
import { MAX_REF_CARDS, absoluteAppLink, lookupKey, messageOnHost, readMessageLink } from './message-link.mjs';
import { ownHostIdOrNull } from './host-ref.mjs';
import { parseStructure, codeRoles, listClass, markerExtra, lineIndent, nestDepth } from './md-structure.mjs';
import { highlightMentions, paintChecklist } from './md-decorations.mjs';
const keyLabel = (key) => key;

// ---------------------------------------------------------------- エスケープ

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** テキストノード・属性値の共通エスケープ。& を最初に潰すので実体参照の二重解釈は起きない */
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
/** 段落中の改行は <br> にする（チャットの見た目に合わせる） */
const text = (s) => esc(s).replace(/\n/g, "<br>");

/** Local files are served by the authenticated host, never by file://. */
function localFileUrl(raw) {
  if (!/^[a-z]:[\\/]/i.test(raw) && !/^\/(?!\/|local-file(?:\?|$)|present-body\?)/.test(raw)) return null;
  return `/local-file?path=${encodeURIComponent(raw.replace(/:\d+(?::\d+)?$/, ""))}`;
}

/**
 * リンク先を検査する。http(s) と相対のみ許可し、それ以外のスキームは null を返す。
 * javascript: / data: / vbscript: はもちろん、未知のスキームも全部落とす。
 * 制御文字・空白を抜いてから判定するのは "java\tscript:" のような細工を弾くため。
 */
export function safeUrl(u) {
  const raw = String(u ?? "").trim();
  if (!raw) return null;
  if (/^file:/i.test(raw)) { const ref = fileReference(raw); return ref ? localFileUrl(ref.path) : null; }
  const local = localFileUrl(raw);
  if (local) return local;
  const ref = fileReference(raw);
  if (ref?.line) return safeUrl(ref.path);
  const bare = raw.replace(/[\u0000-\u0020\u007f\u00a0\u2028\u2029]/g, "");
  if (/^https?:\/\//i.test(bare)) return raw;
  // スキームらしきものが付いていて http(s) でなければ拒否
  if (/^[a-z][a-z0-9+.\-]*:/i.test(bare)) return null;
  // ここまで来たら相対パス・#anchor・?query・//host。いずれもページのスキームを継ぐ
  return raw;
}

/**
 * <img> に出してよい URL か。外向きの通信を勝手に起こさないよう data:image と相対だけ通す。
 * md 中の画像はこれで判定する（モデルが書いた URL で勝手に外部へ取りに行かせない）。
 */
function safeImg(u) {
  const raw = String(u ?? "").trim();
  const local = localFileUrl(raw);
  if (local) return local;
  if (/^[\\/]{2}|\\|[\u0000-\u001f\u007f]/.test(raw)) return null;
  if (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(raw)) return raw;
  if (/^[a-z][a-z0-9+.\-]*:/i.test(raw.replace(/[\u0000-\u0020]/g, ""))) return null;
  return raw || null;
}

/**
 * present の画像用。safeImg に加えて、同一オリジンの http(s) を許す。
 * core が token 付き HTTP で配信する経路（設計メモ §7）を塞がないため。外部ホストは通さない。
 */
export function presentImg(u, origin) {
  const ok = safeImg(u);
  if (ok !== null) return ok;
  const raw = String(u ?? "").trim();
  try {
    const url = new URL(raw);
    if (/^https?:$/.test(url.protocol) && url.origin === origin) return raw;
  } catch { /* URL として壊れているものは通さない */ }
  return null;
}

// ---------------------------------------------------------- シンタックスハイライト
//
// js / ts / json / bash / md 程度の軽量な自前トークナイザ。外部ライブラリは使わない。
// 完全な字句解析は狙わない（正規表現リテラルなどは諦める）。読みやすさが上がれば十分。

const KW_JS =
  "const|let|var|function|return|if|else|for|while|of|in|new|class|extends|import|export|from|as|" +
  "async|await|try|catch|finally|throw|typeof|instanceof|delete|void|yield|switch|case|break|continue|" +
  "default|do|this|super|static|get|set|interface|type|enum|implements|declare|namespace|readonly|" +
  "public|private|protected|abstract|satisfies|keyof|infer";

const KW_SH =
  "if|then|elif|else|fi|for|while|until|do|done|case|esac|function|in|return|local|export|" +
  "source|set|unset|echo|cd|exit|trap|shift|read";

const GRAMMARS = {
  js:
    "(?<cm>\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/)" +
    "|(?<str>\"(?:\\\\.|[^\"\\\\\\n])*\"|'(?:\\\\.|[^'\\\\\\n])*'|`(?:\\\\.|[^`\\\\])*`)" +
    "|(?<lit>\\b(?:true|false|null|undefined|NaN|Infinity)\\b)" +
    "|(?<kw>\\b(?:" + KW_JS + ")\\b)" +
    "|(?<num>\\b\\d[\\w.]*\\b)" +
    "|(?<fn>\\b[A-Za-z_$][\\w$]*(?=\\s*\\())",
  json:
    "(?<key>\"(?:\\\\.|[^\"\\\\])*\")(?=\\s*:)" +
    "|(?<str>\"(?:\\\\.|[^\"\\\\])*\")" +
    "|(?<lit>\\b(?:true|false|null)\\b)" +
    "|(?<num>-?\\b\\d[\\d.eE+\\-]*)",
  bash:
    "(?<cm>(?:^|(?<=\\s))#[^\\n]*)" +
    "|(?<str>\"(?:\\\\.|[^\"\\\\])*\"|'[^']*')" +
    "|(?<var>\\$\\{[^}\\n]*\\}|\\$[A-Za-z_]\\w*|\\$[@*#?$!0-9])" +
    "|(?<kw>\\b(?:" + KW_SH + ")\\b)" +
    "|(?<opt>(?<=^|\\s)--?[A-Za-z][\\w\\-]*)",
  md:
    "(?<cm>^[ ]{0,3}#{1,6}[^\\n]*)" +
    "|(?<str>```[^\\n]*|`[^`\\n]+`)" +
    "|(?<kw>^[ \\t]*(?:[-*+]|\\d{1,9}[.)])[ \\t])" +
    "|(?<lit>\\*\\*[^*\\n]+\\*\\*)" +
    "|(?<var>!?\\[[^\\]\\n]*\\]\\([^)\\n]*\\))" +
    "|(?<opt>^[ ]{0,3}>[^\\n]*)",
};

const LANG_ALIAS = {
  js: "js", javascript: "js", jsx: "js", mjs: "js", cjs: "js", node: "js",
  ts: "js", typescript: "js", tsx: "js",
  json: "json", jsonc: "json",
  sh: "bash", bash: "bash", shell: "bash", zsh: "bash", console: "bash", shellsession: "bash",
  md: "md", markdown: "md",
};

/** 拡張子 → 言語ラベル（present の text/file 表示で使う） */
export function langFromPath(p) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(p ?? ""));
  return m ? m[1].toLowerCase() : "";
}

/** コード本文を「エスケープ済み HTML 文字列」にする。ハイライトできない言語はエスケープのみ */
function highlight(code, lang) {
  const key = LANG_ALIAS[String(lang ?? "").toLowerCase()];
  const src = GRAMMARS[key];
  // 巨大なコードで正規表現に時間を使わない。素のエスケープに落とす
  if (!src || code.length > 20000) return esc(code);
  const re = new RegExp(src, "gm");
  const out = [];
  let last = 0, m;
  while ((m = re.exec(code))) {
    if (m[0] === "") { re.lastIndex++; continue; } // 空マッチで止まらない保険
    out.push(esc(code.slice(last, m.index)));
    const kind = Object.keys(m.groups).find((k) => m.groups[k] !== undefined);
    out.push(`<span class="tok-${kind}">${esc(m[0])}</span>`);
    last = re.lastIndex;
  }
  out.push(esc(code.slice(last)));
  return out.join("");
}

/**
 * コードブロックの共通ガワ。横スクロールは .code-block の内側（pre）に閉じ込める。
 * 本文を横に伸ばさないための min-width:0 は style.css 側で当てている。
 * 返すのはエスケープ済みの HTML 文字列。markdown を通さずコードだけ出したい所（設定ファイルの全文）も使う。
 */
export function codeBlock(code, lang, copy = true) {
  const label = lang ? `<span class="code-lang">${esc(lang)}</span>` : "";
  return `<div class="code-block"><div class="code-actions">${label}${copy ? "<md-code-copy></md-code-copy>" : ""}</div><pre><code>${highlight(code, lang)}</code></pre></div>`;
}

// ------------------------------------------------------------------ インライン

// 一度の走査で全部拾う。名前付きグループで分岐する。
// 強調の本文に上限を付けているのは、閉じ記号の無い長文でバックトラックが暴れないようにするため。
const INLINE_SRC =
  "\\\\(?<bs>[\\\\`*_{}\\[\\]()#+\\-.!|>~])" +
  "|(?<ticks>`+)(?<code>[\\s\\S]*?)\\k<ticks>(?!`)" +
  "|(?<img>!)?\\[(?<label>(?:\\\\.|[^\\]\\\\\\n]){0,500})\\]" +
  "\\((?:<(?<angleHref>[^<>\\n]{1,2000})>|(?<href>(?:\\\\.|[^()\\s\\\\]){0,2000}))(?:\\s+\"(?<title>[^\"\\n]{0,200})\")?\\)" +
  "|<(?<auto>https?:\\/\\/[^\\s<>\"]{1,2000})>" +
  `|(?<url>${URL_SOURCE})` +
  `|(?<win>${WINDOWS_PATH_SOURCE})` +
  "|(?<st>\\*\\*|__)(?<stb>[\\s\\S]{1,1000}?)\\k<st>" +
  "|(?<em>[*_])(?<emb>[^\\s*_][\\s\\S]{0,1000}?)\\k<em>" +
  "|~~(?<del>[\\s\\S]{1,1000}?)~~";

/**
 * ファイルリンク。Markdown のリンク・自動リンク・所在の一行が同じ形を出す（押すと右パネル、右クリックで操作）。
 * inner はエスケープ済みの HTML
 */
export function fileAnchor(ref, inner, extra = "", href = safeUrl(ref.path) ?? "", attributes = "") {
  return `<a class="md-link file-link${extra}" href="${esc(href)}" data-file-path="${esc(ref.path)}"${ref.line ? ` data-file-line="${ref.line}"` : ""}${attributes}>${inner}</a>`;
}

/**
 * 文中の URL のリンク。押すと既定のブラウザーで開く（web/link-open.mjs）。u は bareUrl / wholeUrl が通したもの、
 * inner はエスケープ済みの HTML。字が URL そのものなので、名前で偽る余地は無い
 */
function urlAnchor(u, inner, extra = "") {
  return `<a class="md-link${extra}" href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${inner}</a>`;
}

/** 画像の下に添える所在の一行: ファイル名（右パネルで開く）・フォルダー（全体は title）・⋯（操作） */
export function whereHtml(path, t = keyLabel, fileHref = undefined) {
  const name = baseName(path), dir = dirName(path).replace(/[\\/]+$/, ""), label = esc(t("files.actionsFor", { name }));
  const ref = { path, line: null };
  return `<span class="file-where">${fileAnchor(ref, esc(name), "", fileHref?.(ref))}` +
    (dir ? `<span class="file-where-dir" title="${esc(dir)}">${esc(dir)}</span>` : "") +
    `<button type="button" class="btn btn-icon file-more" data-file-menu="${esc(path)}" aria-haspopup="menu" aria-label="${label}" title="${label}">${moreIcon}</button></span>`;
}

/**
 * インライン記法を HTML にする。src は生のまま渡すこと（ここでエスケープする）。
 * noLink はリンクの中身を描くとき。パスを自動でリンクにしない（<a> の入れ子を作らない）
 */
function inline(src, options, depth = 0, noLink = false) {
  const { fileHref } = options;
  const s = String(src ?? "");
  if (depth > 4) return text(s); // 病的なネストで止まる
  const re = new RegExp(INLINE_SRC, "g"); // 再帰するので毎回作る（lastIndex の共有を避ける）
  const out = [];
  let last = 0, m;
  while ((m = re.exec(s))) {
    const g = m.groups;
    out.push(text(s.slice(last, m.index)));
    let handled = true;

    if (g.bs !== undefined) {
      out.push(esc(g.bs)); // \* などのエスケープ。記号そのものを出す
    } else if (g.code !== undefined) {
      // 前後に空白が1つずつ付いていたら剥がす（CommonMark 準拠）
      const c = /^ .* $/s.test(g.code) ? g.code.slice(1, -1) : g.code;
      // 中身全体が 1 つのパスならファイルリンク（`web/render.mjs`・`D:\a b\c.md:42`）、1 つの URL なら URL のリンク
      const u = noLink ? null : wholeUrl(c);
      const ref = noLink || u ? null : looksLikePath(c);
      out.push(u ? urlAnchor(u, `<code>${esc(c)}</code>`, " code-link")
        : ref ? fileAnchor(ref, `<code>${esc(c)}</code>`, " code-link", fileHref?.(ref)) : `<code>${esc(c)}</code>`);
    } else if (g.label !== undefined) {
      out.push(link(g.img === "!", g.label, g.angleHref ?? g.href, g.title, options, depth, noLink, g.angleHref !== undefined));
    } else if (g.auto !== undefined) {
      // <URL> は「引用カードを出さない」書き方（入力欄のプレビューの ✕ が書く。web/message-refs.mjs）
      out.push(link(false, g.auto, g.auto, undefined, options, depth, noLink, true));
    } else if (g.url !== undefined) {
      // 地の文の URL。範囲は ASCII の字まで（web/url-detect.mjs）。末尾の句読点は外して、続きから読み直す
      const u = noLink ? null : bareUrl(g.url);
      if (!u) handled = false;
      else {
        out.push(refAnchor(u, null, options) ?? urlAnchor(u, esc(u)));
        re.lastIndex = m.index + u.length;
      }
    } else if (g.win !== undefined) {
      // 地の文の Windows の絶対パス。末尾の句読点は外して、続きから読み直す
      const found = noLink ? null : findWindowsPaths(g.win)[0];
      if (!found || found.start !== 0) handled = false;
      else {
        out.push(fileAnchor(found, esc(g.win.slice(0, found.end)), "", fileHref?.(found)));
        re.lastIndex = m.index + found.end;
      }
    } else if (g.stb !== undefined) {
      if (wordInner(s, m.index, g.st)) handled = false;
      else out.push(`<strong>${inline(g.stb, options, depth + 1, noLink)}</strong>`);
    } else if (g.emb !== undefined) {
      if (wordInner(s, m.index, g.em)) handled = false;
      else out.push(`<em>${inline(g.emb, options, depth + 1, noLink)}</em>`);
    } else if (g.del !== undefined) {
      out.push(`<del>${inline(g.del, options, depth + 1, noLink)}</del>`);
    } else {
      handled = false;
    }

    if (handled) {
      last = re.lastIndex;
    } else {
      // 記法として扱わない。開始記号1文字だけ地の文として出し、続きから読み直す
      out.push(esc(s[m.index]));
      last = m.index + 1;
      re.lastIndex = last;
    }
  }
  out.push(text(s.slice(last)));
  return out.join("");
}

/**
 * 自分の発言の本文（平文）を HTML にする。Markdown としては解釈せず、字は書いたとおりに残す（改行は CSS の pre-wrap）。
 * パスだけは AI の本文と同じ厳しい判定でファイルリンクにする: 地の文の Windows の絶対パスと、` で囲んだ中身全体が 1 つのパス
 * （` は書いたまま残し、中身だけをリンクにする）。
 * URL も同じ判定でリンクにする（地の文の裸の URL と、` で囲んだ中身全体が 1 つの URL）。
 * paths:false は URL だけをリンクにする（完了通知・委譲の依頼。パスは字のまま）。返すのはエスケープ済みの HTML
 */
export function plainTextHtml(src, { paths = true } = {}) {
  const s = String(src ?? "");
  if (s.length > 100_000) return esc(s);
  const re = new RegExp((paths ? `(?<ticks>\`+)(?<code>[^\\n]{1,1024}?)\\k<ticks>(?!\`)|(?<win>${WINDOWS_PATH_SOURCE})|` : "") + `(?<url>${URL_SOURCE})`, "g");
  const out = [];
  let last = 0, m;
  while ((m = re.exec(s))) {
    const g = m.groups;
    if (g.code !== undefined) {
      const c = /^ .* $/s.test(g.code) ? g.code.slice(1, -1) : g.code;
      const u = wholeUrl(c);
      const ref = u ? null : looksLikePath(c);
      if (!u && !ref) continue;   // パスでも URL でもない ` はそのまま（続きから読む）
      if (u) {
        const pad = c !== g.code ? " " : "";   // 前後に 1 つずつ付いていた空白は、リンクの外に残す
        out.push(esc(s.slice(last, m.index)), esc(g.ticks), pad, urlAnchor(u, esc(c)), pad, esc(g.ticks));
      } else {
        out.push(esc(s.slice(last, m.index)), esc(g.ticks), fileAnchor(ref, esc(g.code)), esc(g.ticks));
      }
      last = re.lastIndex;
      continue;
    }
    if (g.url !== undefined) {
      const u = bareUrl(g.url);
      if (!u) { re.lastIndex = m.index + 1; continue; }
      out.push(esc(s.slice(last, m.index)), urlAnchor(u, esc(u)));
      last = re.lastIndex = m.index + u.length;
      continue;
    }
    const found = findWindowsPaths(g.win)[0];
    if (!found || found.start !== 0) { re.lastIndex = m.index + 1; continue; }
    out.push(esc(s.slice(last, m.index)), fileAnchor(found, esc(g.win.slice(0, found.end))));
    last = re.lastIndex = m.index + found.end;
  }
  out.push(esc(s.slice(last)));
  return out.join("");
}

/** snake_case の途中の _ を強調にしないための判定 */
function wordInner(s, at, delim) {
  return delim[0] === "_" && at > 0 && /[\w\u3040-\u30ff\u4e00-\u9fff]/.test(s[at - 1]);
}

/** リンク／画像を組み立てる。安全でない URL はリンクにせず、文字として出す。nocard は <URL> の書き方（引用カードを出さない） */
function link(isImg, label, href, title, options, depth, noLink = false, nocard = false) {
  const { t, fileHref, deferImages } = options;
  const raw = String(href ?? "").replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]^_`{|}~\\])/g, "$1");
  const tt = title ? ` title="${esc(title)}"` : "";
  if (isImg) {
    const u = safeImg(raw);
    // 外部 http(s) の画像は勝手に取りに行かない。リンクとして出す（設計メモ §7 の方針に揃える）
    if (u === null) return `<a class="md-link" href="${esc(safeUrl(raw) ?? "")}" target="_blank" rel="noopener noreferrer nofollow"${tt}>${inline(label, options, depth + 1, true)}</a>`;
    // ホストのファイルならパスを持たせ、下に所在の一行を添える（リンクの中では添えない）
    const file = u.startsWith("/local-file?") ? fileReference(u) : null;
    const source = deferImages && !/^data:image\//i.test(u) ? 'data-preview-image' : 'src';
    const img = `<img class="md-img" ${source}="${esc(u)}" alt="${esc(label)}"${tt}${file ? ` data-file-path="${esc(file.path)}"` : ""} loading="lazy" referrerpolicy="no-referrer">`;
    return file && !noLink ? `<span class="md-figure">${img}${whereHtml(file.path, t, fileHref)}</span>` : img;
  }
  const u = safeUrl(raw);
  const inner = inline(label, options, depth + 1, true);
  if (u === null) return `<span class="md-link-blocked" title="${esc(t("timeline.link.blocked"))}">${inner}</span>`;
  const file = fileReference(raw);
  if (file) return fileAnchor(file, inner, "", fileHref?.(file) ?? u, tt);
  const named = String(label).trim() !== raw.trim();
  return (noLink ? null : refAnchor(u, named ? inner : null, options, nocard, tt))
    ??`<a class="md-link" href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow"${tt}${nocard ? " data-nocard" : ""}>${inner}</a>`;
}

// ---------------------------------------------------------------- 発言へのリンク（refs を渡したときだけ）
// 本文の中の Pleiad の発言へのリンク（web/message-link.mjs）。字が URL そのものなら、住所の代わりに行き先の名前の札
// （<msg-ref-name>）を置く。発言を指すリンクの下には引用カード（<msg-ref-card>）の置き場を作る。中身を引いて描くのは
// web/ui/history/MessageRefs.tsx（custom element）。カードは 1 つの発言に MAX_REF_CARDS まで（頭から数える）。
// 同じ発言の 2 回目・<URL> の書き方（data-nocard。入力欄の ✕ で外したもの）・場所だけのリンクには出さない

/** カードの置き場の印。文の字はエスケープ済みなので、本文から同じ印は作れない */
const REF_MARK = /<!--msgref:(\d+)-->/g;

/**
 * refs の設定を、1 回の描画で使う入れ物にする。seen（Set）を渡すと、区切って描く複数の区間で数を通しで数える。
 * 'names' は行き先の名前だけ（カードの置き場は作らない。引用カードの本文の中で、さらにカードを入れ子にしないため）
 */
function refsState(refs, hostId) {
  if (!refs) return null;
  return { list: [], seen: refs instanceof Set ? refs : new Set(), cards: refs !== 'names', hostId };
}

let refHost = () => null;
export function setRefHostSource(source) { refHost = source; }

/** 発言・ページへのリンク。inner が null なら行き先の名前の札を中に置く。Pleiad の発言・ページへのリンクでなければ null */
function refAnchor(u, inner, options, nocard = false, tt = "") {
  const refs = options.refs;
  if (!refs) return null;
  // AI が書くページのリンクは今の Pleiad の中の相対の住所（#pleiad/pages/…）。今の住所で読む（リンクの href はそのまま）
  const abs = /^https?:/i.test(u) ? u : absoluteAppLink(u, globalThis.location);
  const link = abs && readMessageLink(abs);
  const ref = link && messageOnHost(link, refs.hostId ?? refHost(), ownHostIdOrNull());
  if (!ref || (abs !== u && !ref.pageId)) return null;
  const source = refs.hostId ? ` data-ref-host="${esc(refs.hostId)}"` : "";
  const key = lookupKey(ref);
  let mark = "";
  if (refs.cards && !nocard && ref.card && !refs.seen.has(key) && refs.seen.size < MAX_REF_CARDS) {
    refs.seen.add(key);
    mark = `<!--msgref:${refs.list.push({ href: abs, source }) - 1}-->`;
  }
  const label = inner ?? `<msg-ref-name data-href="${esc(abs)}"${source}>${ref.pageId ? fileIcon : linkIcon}<span class="msg-link-name ld" aria-hidden="true"></span></msg-ref-name>`;
  return `<a class="md-link${inner === null ? " msg-link" : ""}" href="${esc(u)}"${source} target="_blank" rel="noopener noreferrer nofollow"` +
    `${inner === null ? "" : tt}${nocard ? " data-nocard" : ""}>${label}</a>${mark}`;
}

const refBox = (hrefs, tag, br = false) =>
  `<${tag} class="msg-refs"${br ? " data-br" : ""}>${hrefs.map(({ href, source }) => `<msg-ref-card data-href="${esc(href)}"${source}></msg-ref-card>`).join("")}</${tag}>`;

const takeRefs = (html, options, hrefs) => html.replace(REF_MARK, (_, n) => { hrefs.push(options.refs.list[Number(n)]); return ""; });

/**
 * 段落のカード: そのリンクを書いた行（<br> で区切った 1 まとまり）のすぐ下。行の終わりの <br> をカードの箱に置き換える（行の区切りを兼ねる）。
 * 最後の行なら、段落の後ろ（詰めたリストの項目では項目の終わり）
 */
function paraWithRefs(s, options, tight) {
  if (!options.refs || !s.includes("<!--msgref:")) return tight ? s : `<p>${s}</p>`;
  const lines = s.split("<br>");
  let out = "", tail = [];
  lines.forEach((line, i) => {
    const hrefs = [];
    out += takeRefs(line, options, hrefs);
    if (i === lines.length - 1) tail = hrefs;
    else out += hrefs.length ? refBox(hrefs, "span", true) : "<br>";
  });
  if (tight) return out + (tail.length ? refBox(tail, "span") : "");
  return `<p>${out}</p>${tail.length ? refBox(tail, "div") : ""}`;
}

/** 見出し・表のカード: その塊の後ろ */
function blockWithRefs(html, options) {
  if (!options.refs || !html.includes("<!--msgref:")) return html;
  const hrefs = [];
  const clean = takeRefs(html, options, hrefs);
  return clean + refBox(hrefs, "div");
}

// -------------------------------------------------------------------- ブロック
// 構造は web/md-structure.mjs（入力欄と同じ解き方。CommonMark のブロック）。ここは木を HTML にするだけ。
// 入れ子の深さは切らない（引用・リストの何段目でも同じ部品で描く）。字下げ・記号・番号の決まりも md-structure.mjs と web/style.css。

/** `|` 区切りのセル分割。\| はセル内の縦棒として扱う */
function cells(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (/(^|[^\\])\|$/.test(s)) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}

/** 字の幅（全角 1 字を 2、半角を 1） */
function widthOf(s) {
  let width = 0;
  for (const ch of s) width += ch.charCodeAt(0) > 0xff ? 2 : 1;
  return width;
}

/**
 * 見た目の行数の見積もり。吹き出しの 1 行に入る字数（全角 1 字を 2、半角を 1 と数えて 88 桁）で折り返したものとして数える。
 * 空行は数えない（自分の発言を約 8 行で畳む目安。実測はしない）
 */
export function visualLines(text) {
  let n = 0;
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    n += Math.max(1, Math.ceil(widthOf(line) / 88));
  }
  return n;
}

const inLooseList = (node) => {
  for (let n = node; n; n = n.parent) if (n.t === "list" && !n.tight) return true;
  return false;
};

/**
 * 一番外のブロック 1 つの見た目の行数（visualLines と同じ数え方）。入れ子の字下げの分だけ 1 行に入る字数を減らし
 * （リスト 1 段で 3 桁、引用 1 段で 2 桁。24 桁より狭くはしない）、緩いリストの中の空行（段落の間）は 2 つで 1 行と数える
 */
function blockLines(node, src, lines) {
  let n = 0, gaps = 0;
  for (let i = node.start; i <= node.end && i < src.length; i++) {
    const s = src[i].slice(lines[i].at);
    if (!s.trim()) { if (inLooseList(lines[i].node)) gaps++; continue; }
    const { l1, ln, q } = lineIndent(lines[i].node);
    n += Math.max(1, Math.ceil(widthOf(s) / Math.max(24, 88 - (l1 + ln) * 3 - q * 2)));
  }
  return Math.max(1, n + Math.floor(gaps / 2));
}

function tableHtml(node, options) {
  const { t } = options;
  const [headRow, delimRow, ...body] = node.rows;
  const head = cells(headRow.text);
  const align = cells(delimRow.text).map((c) =>
    /^:-+:$/.test(c) ? "center" : /-+:$/.test(c) ? "right" : /^:-+/.test(c) ? "left" : "");
  const at = (n) => (align[n] ? ` style="text-align:${align[n]}"` : "");
  const th = head.map((c, n) => `<th${at(n)}>${inline(c, options)}</th>`).join("");
  const tb = body.map((row) => {
    const r = cells(row.text);
    return `<tr>${head.map((_, n) => `<td${at(n)}>${inline(r[n] ?? "", options)}</td>`).join("")}</tr>`;
  }).join("");
  return `<div class="table-wrap" tabindex="0" role="region" aria-label="${esc(t("timeline.md.table"))}"><table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table></div>`;
}

/** リスト。番号は最初の番号から（start）、2 桁以上の番号は記号の幅（--mk）を足す。記号はクラス（md-structure.mjs の listClass） */
function listHtml(list, options) {
  const tag = list.ordered ? "ol" : "ul";
  const start = list.ordered && list.startNum !== 1 ? ` start="${list.startNum}"` : "";
  const mk = markerExtra(list);
  const items = list.children.map((item) => `<li>${blocksHtml(item.children, options, list.tight)}</li>`).join("");
  return `<${tag} class="${listClass(list)}"${start}${mk ? ` style="--mk:${mk}"` : ""}>${items}</${tag}>`;
}

/** tight: 詰めたリストの項目の中（段落を <p> で包まない） */
function blockHtml(node, options, tight = false) {
  const { t, mermaid } = options;
  switch (node.t) {
    case "para": {
      const s = inline(node.rows.map((r) => r.text).join("\n").replace(/[ \t]+$/gm, ""), options);
      return paraWithRefs(s, options, tight);
    }
    case "heading": return blockWithRefs(`<h${node.level}>${inline(node.text, options)}</h${node.level}>`, options);
    case "hr": return "<hr>";
    case "code": {
      const lang = (node.info.split(/[ \t]/)[0] ?? "").slice(0, 30);
      const code = codeBlock(node.rows.map((r) => r.text).join("\n"), lang, options.copy !== false);
      return mermaid && node.closed && lang.toLowerCase() === "mermaid" ? `<md-mermaid>${code}</md-mermaid>` : code;
    }
    case "table": return blockWithRefs(tableHtml(node, options), options);
    case "bq": return `<blockquote>${blocksHtml(node.children, options)}</blockquote>`;
    case "list": return listHtml(node, options);
    default: return "";
  }
}
const blocksHtml = (nodes, options, tight = false) => nodes.map(n => blockHtml(n, options, tight)).join("");

/** 深い入れ子は、狭い幅でも中身の字が読めるよう、その囲みだけを横にスクロールさせる（Tab で入れ、読み上げで名前が分かる囲み） */
const SCROLL_DEPTH = 6;
function topHtml(node, options) {
  const { t } = options;
  const html = blockHtml(node, options);
  if ((node.t !== "list" && node.t !== "bq") || nestDepth(node) < SCROLL_DEPTH) return html;
  return `<div class="md-scroll" tabindex="0" role="region" aria-label="${esc(t("timeline.md.scroll"))}">${html}</div>`;
}

function structureOf(src) {
  const s = String(src ?? "").replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  if (!s.trim()) return null;
  const lines = s.split("\n");
  return { src: lines, ...parseStructure(lines) };
}

/**
 * markdown を HTML 文字列にする。
 * @param {string} src 生の markdown（信用しない）
 * @param {{t?: (key: string, values?: Record<string, unknown>) => string, document?: Document,
 *   mentionNames?: string[], mentionBots?: {id?: string, name?: string, color?: number}[], checklist?: boolean,
 *   fileHref?: (ref: {path: string, line?: number | null}) => string, mermaid?: boolean, deferImages?: boolean,
 *   refHostId?: string | null, refs?: boolean | 'names' | Set<string>}} options refs: 発言へのリンクを行き先の名前にし、引用カードの置き場を作る（発言の本文だけ）。
 *   Set を渡すと、区切って描く複数の区間でカードの数を通しで数える。'names' は名前だけでカードを作らない（引用カードの本文）
 * @returns {string} エスケープ済みの HTML。メンションとチェックリストは渡された Document の未接続の要素で描く。
 */
export function renderMarkdown(src, { t = keyLabel, document, mentionNames = [], mentionBots = [], checklist = false, fileHref, mermaid = true, deferImages = false, refs = false, refHostId } = {}) {
  const st = structureOf(src);
  if (!st) return "";
  const options = { t, fileHref, mermaid, deferImages, refs: refsState(refs, refHostId) };
  const html = st.root.children.map(node => topHtml(node, options)).join("");
  if (!document || (!mentionNames.length && !checklist)) return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  highlightMentions(template.content, mentionNames, mentionBots);
  if (checklist) paintChecklist(template.content);
  return template.innerHTML;
}

/**
 * renderMarkdown と同じ描画を、一番外のブロックごとに分けて返す（自分の発言。段落の境目で畳むため。リストは途中で切らない）。
 * @returns {{html: string, lines: number}[]} lines は見た目の行数の見積もり（blockLines）
 */
export function renderMarkdownBlocks(src, { t = keyLabel, refs = false, refHostId } = {}) {
  const st = structureOf(src);
  if (!st) return [];
  const options = { t, mermaid: true, refs: refsState(refs, refHostId) };
  return st.root.children.map(node => ({ html: topHtml(node, options), lines: blockLines(node, st.src, st.lines) }));
}

/**
 * 流れている返事の描き直し用。renderMarkdown と同じ描画を、一番外のブロックごとの HTML 文字列にして返す
 * （final の結果を連ねると renderMarkdown の出力と同じ）。
 * - 確定したブロック（後ろに次のブロックが続くもの）は cache（Map。ブロックの位置・種類・原文 → HTML）で作り直さない
 * - 最後のブロックは書きかけ。final でない間は、コードブロックのコピーの操作（<md-code-copy>）を付けずに返す
 *   （操作は押せる字が揃ってから付ける。毎コマ作り直すたびに React の根を作らない）
 * @param {string} src
 * @param {{t?: Function, cache?: Map<string, string>, final?: boolean}} options
 * @returns {string[]}
 */
export function renderMarkdownStreamBlocks(src, { t = keyLabel, cache = new Map(), final = false } = {}) {
  const st = structureOf(src);
  if (!st) return [];
  const nodes = st.root.children;
  return nodes.map((node, i) => {
    if (i === nodes.length - 1 && !final) return topHtml(node, { t, mermaid: true, copy: false });
    // 位置と種類と閉じているかも鍵に入れる（同じ文面でも、前の文脈で読み方が変わりうる・書きかけの囲みは閉じたら別物）
    const key = `${i}:${node.t}:${node.closed ? 1 : 0}:${st.src.slice(node.start, node.end + 1).join("\n")}`;
    let html = cache.get(key);
    if (html === undefined) { html = topHtml(node, { t, mermaid: true }); cache.set(key, html); }
    return html;
  });
}

/** 行ごとに、コードフェンスの中（開き・閉じの行も含む）か。renderMarkdown がコードとして読む範囲と同じ（リスト・引用の中のフェンスも） */
export function codeFenceMask(lines) {
  return codeRoles(parseStructure(lines).lines).map(Boolean);
}
