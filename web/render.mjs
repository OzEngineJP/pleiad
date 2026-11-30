import { withoutVisualizeReferences } from './visualize-reference.mjs';
import { fileReference, baseName, looksLikePath } from './file-reference.mjs';
import * as markdown from './md-render.mjs';
import { langFromPath, esc, safeUrl, fileAnchor } from './md-render.mjs';
import { installMarkdownMermaid } from './md-mermaid-browser.mjs';
export { codeFenceMask, langFromPath, plainTextHtml, visualLines } from './md-render.mjs';

import { visualizationFrame, openVisualizationTab, visualizationBundleNotice, visualizationOsAllowed } from './visualize-frame.mjs';
import { wireWiden } from './visualize-widen.mjs';
import { el, chevron, svgEl } from "./dom.mjs";
import { fmt, t } from "./i18n.mjs";
import { terminalView, updateTerminal } from "./terminal.mjs";
import { localTime, toolTimeShort, toolTimeLong, toolDuration } from "./server-clock.mjs";
import { copyIcon, moreIcon, panelIcon, openInBrowserIcon } from './icons.mjs';
import { isLazy, presentBodyUrl, fetchPresentBody, whenNear } from './present-lazy.mjs';
import { isPlyDelegateToolName } from './delegate-result.mjs';
import { renderWorktreeLine } from './worktree-ui.mjs';
import { renderChromeHandoverLine, renderChromeClosedLine } from './chrome-control.mjs';
import { renderChromeProfileLine } from './chrome-profile-menu.mjs';
import { renderChromeDownloadLine } from './chrome-downloads.mjs';
import { renderSettingsChangeLine } from './settings-trace.mjs';
import { COMPUTER_PREFIX, isComputerTool, computerToolName, computerVerb, computerInfo, reasonShort, reasonLong, shotsOf, shotButton, stopMark, unverifiedText, unverifiedMark, unverifiedOpenLink } from './computer-use.mjs';
import { resetDateText } from './plus-key-row.mjs';
import { FILE_KEYS } from './file-keys.mjs';
import { lineCount, diffLines, changeOf } from './tool-change.mjs';
import { isLazyInput, fetchToolInput } from './tool-input-lazy.mjs';

installMarkdownMermaid(t);

export const renderMarkdown = (source) => markdown.renderMarkdown(source, { t });
export const renderMarkdownBlocks = (source) => markdown.renderMarkdownBlocks(source, { t });
export const codeBlock = (code, lang) => markdown.codeBlock(code, lang, t);
export const whereHtml = (path) => markdown.whereHtml(path, t);
export const presentImg = (url) => markdown.presentImg(url, globalThis.location?.origin);

/** 会話の可視化の参照は別のカードで描く。本文はページと同じ Markdown の描画を使う。 */
export function renderAssistantMarkdown(src, savedReferences) {
  return renderMarkdown(withoutVisualizeReferences(src, savedReferences));
}

/** 右の欄を開いている（会話の列は狭まり、可視化を列の中で広げる余地が無い） */
const paneOpen = () => globalThis.document?.body?.classList.contains('file-preview-open') === true;

// ------------------------------------------------------------------- present

// iframe の中身の高さは sandbox かつスクリプト無しでは測れない。
// 妥協案として固定高 + 縦スクロールにし、段階的に高さを選べるようにする。
const HEIGHTS = [["small", 240], ["medium", 440], ["large", 760]];

// i18n-dynamic: timeline.present.kind.
// i18n-dynamic: timeline.present.height.
const kindLabel = (kind) => (kind === "html" ? "HTML" : t(`timeline.present.kind.${kind}`));

/** モデル生成 HTML に CSP を差し込む。head があればその直後、無ければ先頭に置く */
export function mountRenderedMarkdown(node, html) { node.innerHTML = html; }

export function withCsp(html) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;
  const s = String(html ?? "");
  if (/<head[^>]*>/i.test(s)) return s.replace(/<head[^>]*>/i, (m) => m + meta);
  if (/<html[^>]*>/i.test(s)) return s.replace(/<html[^>]*>/i, (m) => `${m}<head>${meta}</head>`);
  return meta + s;
}

/**
 * 本文が印のままの提示（ADR 0182）の枠。見える近くに来るまで本文を取らず、高さは本物の枠（iframe の既定 150px）と同じにして、
 * 差し替えても下の行が動かないようにする。取れなかったときは押すともう一度取る
 */
function lazyHold() {
  const hold = el('div', 'present-lazy');
  const shimmer = () => {
    hold.replaceChildren(el('span', 'history-line'));
    hold.removeAttribute('role');
    hold.setAttribute('aria-busy', 'true');
    hold.setAttribute('aria-label', t('timeline.present.loadingBody'));
  };
  shimmer();
  hold.failed = (retry) => {
    hold.replaceChildren(el('div', 'present-note', t('timeline.present.bodyFailed')));
    hold.removeAttribute('aria-busy');
    hold.setAttribute('role', 'button');
    hold.tabIndex = 0;
    hold.onclick = () => { hold.onclick = null; hold.tabIndex = -1; shimmer(); retry(); };
  };
  return hold;
}

/** 印の本文を、近づいたときに取って place(text) に渡す。取れなければ枠を「もう一度」にする */
function loadWhenNear(hold, ev, place) {
  const run = () => fetchPresentBody(ev, 'content').then(place, () => hold.failed(run));
  whenNear(hold, run);
}

/**
 * present イベントをカード要素にする。
 * @param {{kind:"image"|"html"|"text"|"file", caption?:string, path?:string,
 *          content?:string, dataUri?:string, truncated?:boolean}} ev
 * @returns {HTMLElement}
 */
export function renderPresent(ev) {
  const e = ev ?? {};
  // 返答の下の変更の行（kind: 'git'。ADR 0085）は、記録をやめた（ADR 0354）。古い保存分はここへ来る前に省く（web/timeline.mjs）が、
  // 来ても「未知の種類」のカードにせず、何も出さない
  if (e.kind === 'git') { const none = el('div'); none.hidden = true; return none; }
  // worktree で始めた印の行（ADR 0089）
  if (e.kind === 'worktree') return renderWorktreeLine(e);
  // 引き継いで戻した行（エージェントの Chrome の窓。ADR 0154）
  if (e.kind === 'chromeHandover') return renderChromeHandoverLine(e);
  // エージェントが Chrome のプロフィールを切り替えた行
  if (e.kind === 'chromeProfile') return renderChromeProfileLine(e);
  if (e.kind === 'chromeClosed') return renderChromeClosedLine(e);
  // Chrome のウィンドウで終わったダウンロードの行（docs/inapp-browser.md「ダウンロード」）
  if (e.kind === 'chromeDownload') return renderChromeDownloadLine(e);
  // 作業中に設定を変えた跡の行（docs/design-system.md「作業中の設定の変更」・ADR 0341）
  if (e.kind === 'settingsChange') return renderSettingsChangeLine(e);
  const kind =["image", "html", "text", "file", "visualization"].includes(e.kind) ? e.kind : "text";
  const card = el("figure", `present present-${kind}`);

  const cap = el("figcaption", "present-cap");
  cap.append(el("span", "present-kind", kindLabel(kind)));
  cap.append(el("span", "present-title", e.caption ?? ""));
  card.append(cap);

  const body = el("div", "present-body");
  card.append(body);

  if (kind === 'visualization' && !e.truncated) {
    if (e.error) body.append(el('div', 'present-note', e.error));
    else {
      card.classList.add('visualize-seamless');
      card.addEventListener('pointerleave', () => card.classList.remove('point'));
      card.setAttribute('aria-label', t('timeline.present.namedVisualization', { title: e.caption || kindLabel(kind) }));
      cap.remove();
      const lazyContent = isLazy(e, 'content');
      if (lazyContent) {
        const hold = lazyHold();
        body.append(hold);
        loadWhenNear(hold, e, (text) => hold.replaceWith(visualizationFrame(text, e.caption, { conversation: true, bundle: e.bundle })));
      } else body.append(visualizationFrame(e.content ?? '', e.caption, { conversation: true, bundle: e.bundle }));
      // 本文が印のままの提示は、保存・サイドパネル・ブラウザーで開くを押したときに本文を取ってから渡す
      const withContent = (use) => lazyContent ? fetchPresentBody(e, 'content').then(use).catch(() => {}) : use(e.content ?? '');
      const controls = el('span', 'present-tools');
      controls.setAttribute('role', 'group');
      controls.setAttribute('aria-label', t('filePreview.visual.actions'));
      controls.append(el('span', 'visualize-title', `${kindLabel(kind)} · ${e.caption ?? ''}`));
      // 見出し行は狭いので、操作はアイコンにしてラベルは title / aria-label に持たせる。
      const tool = (icon, label, className = '') => {
        const b = el('button', `h-btn h-icon ${className}`.trim());
        b.type = 'button'; b.innerHTML = icon; b.title = label; b.setAttribute('aria-label', label);
        controls.append(b);
        return b;
      };
      // 「広げる / 元の幅に戻す」はその場で広げるだけ（列の幅を越えて本文の領域の右端まで。web/visualize-widen.mjs、ADR 0252）。
      // 「ページで開く」は別のボタン: 会話の Chrome のタブへ、無ければ右の欄へ映す（ADR 0295 の 4。狭い画面は右の欄）
      const widen = tool('', '');
      wireWiden(card, widen);
      const open = tool(panelIcon, t('timeline.present.open'), 'visualize-open');
      open.addEventListener('click', event => {
        if (openVisualizationTab(e.bundle, open, e.caption ?? '', e.path)) { event.stopImmediatePropagation(); return; }
        event.stopImmediatePropagation();
        return withContent(content => open.dispatchEvent(new CustomEvent('ply-visualize-browser', { bubbles:true,
          detail:{ content, title:e.caption ?? '', bundle:e.bundle, path:e.path ?? '' } })));
      }, { capture:true });
      // 「外で開く」は元の HTML を既定のブラウザーへ。元のパスがあって、サーバーのある PC の画面（OS の操作）のときだけ
      if (e.path && visualizationOsAllowed()) {
        const external = tool(openInBrowserIcon, t('browser.openExternal'), 'visualize-external');
        external.addEventListener('click', event => { event.stopImmediatePropagation();
          external.dispatchEvent(new CustomEvent('ply-visualize-external', { bubbles:true, detail:{ path:String(e.path) } })); }, { capture:true });
      }
      // 「⋯」は可視化のメニュー（元のファイルをエクスプローラー・会話に保存した版・パスをコピー・HTML を保存。web/file-preview.mjs）
      // withContent は束を持たない記録の「HTML を保存」が使う従来の道（中身から直接保存）
      const more = tool(moreIcon, t('files.currentActions'), 'visualize-menu');
      more.addEventListener('click', event => { event.stopImmediatePropagation();
        const rect = more.getBoundingClientRect();
        more.dispatchEvent(new CustomEvent('ply-visualize-menu', { bubbles:true,
          detail:{ x:rect.left, y:rect.bottom + 4, path:e.path ?? '', hash:e.bundle?.hash, entry:e.bundle?.entry, title:e.caption ?? '', withContent } })); }, { capture:true });
      const notice = visualizationBundleNotice(e.bundle);
      if (notice) body.append(el('p', 'present-note', notice));

      card.append(controls);
      if (e.mode === 'wide') card.classList.add('visualize-wide');
    }
  } else if (e.truncated) {
    body.append(el("div", "present-note", t("timeline.present.truncated")));
  } else if (kind === "image") {
    // 本文が印のままの画像は、<img> が本文の URL を直に読む（loading=lazy で近づいてから取る。HTTP の覚えが効く）
    const pending = isLazy(e, 'dataUri');
    const src = presentImg(pending ? presentBodyUrl(e, 'dataUri') : e.dataUri ?? e.path);
    if (src === null) body.append(el("div", "present-note", t("timeline.present.badImage")));
    else {
      const img = el("img");
      if (pending) {
        // 読めるまでの枠（高さが 0 から伸びて下の行を押さない）。読めなかったら画像の枠のまま「表示できない」
        img.classList.add('present-pending');
        img.addEventListener('load', () => img.classList.remove('present-pending'), { once: true });
        img.addEventListener('error', () => {
          const note = el('div', 'present-note', t('timeline.present.badImage'));
          img.replaceWith(note);
        }, { once: true });
      }
      img.src = src;
      img.alt = e.caption ?? "";
      img.loading = "lazy";
      // パスを持たせる（拡大表示の下端・右クリックのメニューが使う）
      if (e.path && fileReference(String(e.path))) img.dataset.filePath = String(e.path);
      body.append(img);
    }
  } else if (kind === "html") {
    // sandbox は空属性。allow-scripts は絶対に付けない（設計メモ §7 の Bet）
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.loading = "lazy";
    frame.style.height = `${HEIGHTS[1][1]}px`;
    if (isLazy(e, 'content')) {
      const hold = lazyHold();
      body.append(hold);
      loadWhenNear(hold, e, (text) => { frame.srcdoc = withCsp(text); hold.replaceWith(frame); });
    } else { frame.srcdoc = withCsp(e.content ?? ""); body.append(frame); }

    // 高さを段階的に選ばせる。中身の高さは測れないので、これが現実的な落とし所
    const tools = el("span", "present-tools");
    for (const [label, px] of HEIGHTS) {
      const b = el("button", "h-btn", t(`timeline.present.height.${label}`));
      b.type = "button";
      if (px === HEIGHTS[1][1]) b.classList.add("on");
      b.onclick = () => {
        frame.style.height = `${px}px`;
        for (const o of tools.children) o.classList.toggle("on", o === b);
      };
      tools.append(b);
    }
    cap.append(tools);
  } else {
    if (isLazy(e, 'content')) {
      const hold = lazyHold();
      body.append(hold);
      loadWhenNear(hold, e, (text) => {
        const code = el('div');
        code.innerHTML = codeBlock(String(text ?? ''), langFromPath(e.path));
        hold.replaceWith(...code.childNodes);
      });
    } else body.innerHTML = codeBlock(String(e.content ?? ""), langFromPath(e.path));
  }

  // 元パスを小さく添える。ファイルリンクなので押すと右パネルで開き、⋯・右クリックで操作が出る
  if (e.path && kind !== "visualization") {
    const p = el("div", "present-path");
    const full = String(e.path), ref = fileReference(full);
    if (ref) {
      p.innerHTML = fileAnchor({ path: full, line: null }, `<code>${esc(full)}</code>`, " code-link") +
        `<button type="button" class="btn btn-icon file-more" data-file-menu="${esc(full)}" aria-haspopup="menu" aria-label="${esc(t("files.actionsFor", { name: baseName(full) }))}" title="${esc(t("files.actionsFor", { name: baseName(full) }))}">${moreIcon}</button>`;
    } else p.append(el("code", null, full));
    card.append(p);
  }  return card;
}

// ------------------------------------------------------------- ツール呼び出し
//
// 平常時は動詞のラベルだけ。入力と出力は1つのトグル内、生成画像はその外に置く。
//
// ここも入力は一切信用しない。ツール名・input・結果はすべてモデル由来なので、
// DOM に入れるのは textContent か、esc() を通した文字列だけにする。
// 生の値を innerHTML に流す経路は作らない（codeBlock は中身をエスケープしてから返す）。

/** 長すぎる文字列を切る。切ったことが分かるように印を残す */
const clip = (s, n) => {
  const t = String(s ?? "");
  return t.length > n ? t.slice(0, n) + "…" : t;
};

/** パスは末尾側が知りたい情報なので、先頭を省いて末尾 keep 段だけ見せる */
function shortPath(p, keep = 2) {
  const raw = String(p ?? "").trim();
  const separator = /^[a-z]:\\/i.test(raw) || raw.includes("\\") ? "\\" : "/";
  const s = raw.replace(/[\\/]+$/, "");
  if (!s) return "";
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length <= keep ? s : `…${separator}${parts.slice(-keep).join(separator)}`;
}

const fmtN = (n) => fmt.number(n);

/** JSON にして返す。循環などで壊れても表示は止めない */
function toJson(v) {
  try {
    return JSON.stringify(v, null, 2) ?? "";
  } catch {
    return String(v);
  }
}

// ------------------------------------------------------------------ 部品

/** 等幅の1行。長い中身はこの要素の中だけで横スクロールさせる（body に出さない） */
function codeSpan(s, cls) {
  const n = el("code", cls ? `tc-code ${cls}` : "tc-code");
  n.textContent = String(s ?? "");
  return n;
}

/**
 * パス。見せるのは末尾寄り、全体は title に持たせる（属性値なので解釈されない）。
 * 読む・書く・編集の対象は必ずファイルなので、ファイルリンクにする（押すと右パネル、右クリックで操作）
 */
function pathSpan(p, keep = 2) {
  const full = String(p ?? "");
  // <>"|*? はパスに入らない（入っていれば入力が壊れている）。リンクにせず文字のまま
  const ref = full && !/[<>"|*?]/.test(full) ? fileReference(full) : null;
  if (!ref) {
    const n = codeSpan(shortPath(full, keep) || t("timeline.tool.noPath"), "tc-main");
    if (full) n.title = full;
    return n;
  }
  const a = el("a", "tc-main tc-code file-link tc-file", shortPath(full, keep));
  // 押すと右パネルが横取りする。href は認証付きの配信の形にしておく（相対パスでもページ相対の URL を作らない）
  a.setAttribute("href", `/local-file?path=${encodeURIComponent(ref.path)}`);
  a.dataset.filePath = ref.path;
  if (ref.line) a.dataset.fileLine = String(ref.line);
  a.title = full;
  return a;
}

/** 地の文の主役。等幅にしないもの（説明・クエリ・タイトルなど） */
function textMain(s, title) {
  const n = el("span", "tc-main tc-text", String(s ?? ""));
  if (title) n.title = String(title);
  return n;
}

/** 主役に添える補足。長くても1行に収める */
function noteSpan(s, title) {
  const n = el("span", "tc-note", String(s ?? ""));
  if (title) n.title = String(title);
  return n;
}

/** 折りたたみのガワ。中身は呼び出し側が入れる */
function fold(summary, open) {
  const d = document.createElement("details");
  d.className = "tc-fold";
  if (open) d.open = true;
  const s = document.createElement("summary");
  s.textContent = String(summary);
  const body = el("div", "tc-fold-body");
  d.append(s, body);
  return d;
}

/** 開いた中身の 1 節。見出しの字と、こちらで組み立てた（エスケープ済みの）html */
function section(label, htmlOrNode) {
  const box = el("div", "tc-sec");
  box.append(el("div", "tc-section-label", label));
  if (typeof htmlOrNode === "string") { const b = el("div", "tc-sec-body"); b.innerHTML = htmlOrNode; box.append(b); }
  else box.append(htmlOrNode);
  return box;
}

/** 入力を「キー 値」の格子で見せる。スカラーはそのまま、入れ子は 1 行の JSON に。空なら null */
function kvGrid(inp) {
  const entries = Object.entries(inp ?? {}).filter(([, v]) => v != null);
  if (!entries.length) return null;
  const grid = el("div", "tc-kv");
  for (const [k, v] of entries.slice(0, 20)) {
    grid.append(el("span", "k", clip(k, 40)), el("span", "v", clip(typeof v === "object" ? JSON.stringify(v) : String(v), 300)));
  }
  return grid;
}

/** 折りたたみ + コードブロック。codeBlock がエスケープするので innerHTML でよい */
function foldCode(summary, body, lang, open) {
  const d = fold(summary, open);
  d.lastChild.innerHTML = codeBlock(clip(body, 8000), lang ?? "");
  return d;
}

// ------------------------------------------------------------------ 簡易 diff

const DIFF_MAX = 30; // 片側あたりの表示行数。これを超えたら残数だけ出す

/** 記号の列（+ / −）と面の階調だけで見せる差分の枠。色は付けない（docs/design-system.md §2.2） */
function diffBox(oldS, newS) {
  const { del, add } = diffLines(oldS, newS);
  const box = el("div", "tc-diff");
  const put = (arr, cls, mark) => {
    for (const line of arr.slice(0, DIFF_MAX)) {
      const row = el("div", cls);
      row.append(el("span", "g", mark), el("span", null, clip(line, 400)));
      box.append(row);
    }
    if (arr.length > DIFF_MAX) box.append(el("div", "tc-diff-more", t("timeline.tool.diffMore", { count: arr.length - DIFF_MAX, n: fmtN(arr.length - DIFF_MAX) })));
  };
  put(del, "tc-del", "−");
  put(add, "tc-add", "+");
  return { box, del: del.length, add: add.length };
}

/** 差分の折りたたみ（MultiEdit の 1 箇所ごと） */
function diffFold(oldS, newS) {
  const { box, del, add } = diffBox(oldS, newS);
  const d = fold(t("timeline.tool.diff", { del: fmtN(del), add: fmtN(add) }));
  d.lastChild.append(box);
  return d;
}

/** 編集・書き込みが変えた量。まとまりの見出しの「N ファイルを変更」と、行の右端の「−2 +3」に使う。変えないツールは null */
export function toolChange(name, input) {
  const inp = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const raw = String(name ?? "");
  // 何のツールか。名前（Claude）に加えて、バックエンドが申告した shape（applyToolHints。Codex の fileChange・agy の write_file / edit_file）でも決める
  const draw = TOOL_DRAW[raw];
  const kind = raw === "MultiEdit" || draw === drawMultiEdit ? "multi"
    : raw === "Write" || draw === drawWrite ? "write"
    : raw === "Edit" || raw === "NotebookEdit" || draw === drawEdit ? "edit" : null;
  return changeOf(kind, inp);   // 計算はサーバーと共通（web/tool-change.mjs）
}

// ------------------------------------------------------------ ツール別の描画
//
// どれも (card, head, input, name) を受け取り、head に1行分を積む。
// 追加の詳細（コマンド全体・差分・JSON）は card 側に折りたたんで足す。

/** 知らない形の input を「k=v」数個にまとめる */
function summarizeInput(inp) {
  const bits = [];
  const deep = []; // 中身が入れ子のもの。スカラーが足りないときだけ使う
  for (const [k, v] of Object.entries(inp)) {
    if (v == null) continue;
    if (Array.isArray(v)) deep.push(`${k}[${fmtN(v.length)}]`);
    else if (typeof v === "object") deep.push(`${k}{${clip(Object.keys(v).join(","), 30)}}`);
    else if (bits.length < 3) bits.push(`${k}=${clip(String(v), 40)}`);
  }
  // 入力が入れ子だけのツール（questions: [...] のような形）でも空行にしない
  return [...bits, ...deep].slice(0, 3).join(" · ");
}

function drawShell(card, head, inp, name) {
  const cmd = String(inp.command ?? "");
  const folded = cmd.includes("\n") || cmd.length > 160;
  head.append(codeSpan(folded ? clip(cmd.split("\n")[0], 160) : cmd, "tc-main"));

  const notes = [];
  if (name === "PowerShell") notes.push("PowerShell");
  if (inp.run_in_background) notes.push(t("timeline.tool.background"));
  if (inp.description) notes.push(String(inp.description));
  if (notes.length) head.append(noteSpan(notes.join(" · ")));

  if (folded && card) (card.tcInputPane ?? card).append(section(t("timeline.tool.fullCommand", { count: lineCount(cmd), n: fmtN(lineCount(cmd)) }), codeBlock(clip(cmd, 8000), "bash")));
}

function drawRead(card, head, inp) {
  head.append(pathSpan(inp.file_path));
  const bits = [];
  if (inp.pages) bits.push(`p.${clip(inp.pages, 20)}`);
  const off = Number(inp.offset);
  const lim = Number(inp.limit);
  if (Number.isFinite(off) && Number.isFinite(lim)) bits.push(t("timeline.tool.lineRange", { from: fmtN(off), to: fmtN(off + lim) }));
  else if (Number.isFinite(lim)) bits.push(t("timeline.tool.firstLines", { count: lim, n: fmtN(lim) }));
  else if (Number.isFinite(off)) bits.push(t("timeline.tool.fromLine", { n: fmtN(off) }));
  if (bits.length) head.append(noteSpan(bits.join(" · ")));
}

function drawWrite(card, head, inp) {
  head.append(pathSpan(inp.file_path));
  const body = String(inp.content ?? inp.CodeContent ?? "");
  if (body && card) card.append(diffBox("", body).box);
}

function drawEdit(card, head, inp) {
  head.append(pathSpan(inp.file_path));
  // Codex の fileChange: 変更したファイルが複数あれば、最初の 1 つに「ほか n ファイル」を添える
  if (Array.isArray(inp.files) && inp.files.length > 1) head.append(noteSpan(t("timeline.tool.moreFiles", { count: inp.files.length - 1, n: fmtN(inp.files.length - 1) })));
  const a = String(inp.old_string ?? inp.TargetContent ?? "");
  const b = String(inp.new_string ?? inp.ReplacementContent ?? "");
  if (inp.replace_all) head.append(noteSpan(t("timeline.tool.replaceAll")));
  if (card && (a || b)) card.append(diffBox(a, b).box);
}

function drawMultiEdit(card, head, inp) {
  head.append(pathSpan(inp.file_path));
  const edits = Array.isArray(inp.edits) ? inp.edits : [];
  head.append(noteSpan(t("timeline.tool.edits", { count: edits.length, n: fmtN(edits.length) })));
  if (!card) return;
  for (const [i, e] of edits.filter(e => e?.old_string || e?.new_string).slice(0, 10).entries()) {
    const d = diffFold(e?.old_string, e?.new_string);
    d.firstChild.textContent = `${i + 1}. ${d.firstChild.textContent}`;
    card.append(d);
  }
}

function drawGlob(card, head, inp) {
  head.append(codeSpan(clip(inp.pattern ?? "", 160), "tc-main"));
  if (inp.path) head.append(noteSpan(shortPath(inp.path, 3), inp.path));
}

// i18n-dynamic: timeline.tool.grepMode.
const GREP_MODE = { content: "content", files_with_matches: "files", count: "count" };

function drawGrep(card, head, inp) {
  head.append(codeSpan(clip(inp.pattern ?? "", 160), "tc-main"));
  const bits = [];
  if (inp.path) bits.push(shortPath(inp.path, 2));
  if (inp.glob) bits.push(String(inp.glob));
  if (inp.type) bits.push(String(inp.type));
  if (GREP_MODE[inp.output_mode]) bits.push(t(`timeline.tool.grepMode.${GREP_MODE[inp.output_mode]}`));
  if (inp["-i"]) bits.push(t("timeline.tool.ignoreCase"));
  if (inp.multiline) bits.push(t("timeline.tool.multiline"));
  const ctx = inp["-C"] ?? inp.context ?? inp["-A"] ?? inp["-B"];
  if (ctx != null && Number.isFinite(Number(ctx))) bits.push(t("timeline.tool.context", { count: Number(ctx), n: fmtN(ctx) }));
  if (inp.head_limit) bits.push(t("timeline.tool.headLimit", { n: fmtN(inp.head_limit) }));
  if (bits.length) head.append(noteSpan(bits.join(" · "), inp.path ? String(inp.path) : null));
}

function drawTask(card, head, inp) {
  head.append(textMain(inp.description || t("timeline.tool.subagent")));
  const bits = [];
  for (const k of ["subagent_type", "name", "model", "isolation"]) {
    if (inp[k]) bits.push(String(inp[k]));
  }
  if (bits.length) head.append(noteSpan(bits.join(" · ")));
  if (inp.prompt && card) (card.tcInputPane ?? card).append(foldCode(t("timeline.tool.prompt"), String(inp.prompt), "md"));
}

function drawWebFetch(card, head, inp) {
  const raw = String(inp.url ?? inp.Url ?? "");
  // safeUrl は相対パスも通すが、リンクにしてよいのは絶対 http(s) だけにする。
  // 壊れた URL を host 自身への相対リンクにしても意味が無く、押せることが誤解を生む
  const u = /^https?:\/\//i.test(raw.trim()) ? safeUrl(raw) : null;
  if (u === null) {
    if (raw.trim()) head.append(codeSpan(clip(raw, 160), "tc-main"));
  } else {
    // md-link: 会話の文中の URL と同じく、押すと既定のブラウザーで開く（web/link-open.mjs）
    const a = el("a", "md-link tc-main tc-link", clip(raw, 160));
    a.setAttribute("href", u); // 絶対 http(s) かつ safeUrl を通ったものだけ
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer nofollow");
    a.title = raw;
    head.append(a);
  }
  if (inp.prompt) head.append(noteSpan(clip(inp.prompt, 80), String(inp.prompt)));
}

function drawWebSearch(card, head, inp) {
  head.append(textMain(clip(inp.query ?? "", 200)));
  const dom = inp.allowed_domains ?? inp.blocked_domains;
  if (Array.isArray(dom) && dom.length) {
    head.append(noteSpan((inp.allowed_domains ? t("timeline.tool.domainsAllowed", { domains: clip(dom.join(", "), 60) }) : t("timeline.tool.domainsBlocked", { domains: clip(dom.join(", "), 60) }))));
  }
}

const TODO_MARK = { completed: "✓", in_progress: "▸", pending: "・" };

function drawTodo(card, head, inp) {
  const todos = Array.isArray(inp.todos) ? inp.todos : [];
  const cur = todos.find((t) => t?.status === "in_progress");
  const done = todos.filter((t) => t?.status === "completed").length;
  head.append(textMain(cur ? String(cur.activeForm || cur.content || "") : t("timeline.tool.todoCount", { count: todos.length, n: fmtN(todos.length) })));
  head.append(noteSpan(t("timeline.tool.todoDone", { done: fmtN(done), total: fmtN(todos.length) })));

  if (!todos.length || !card) return;
  const d = fold(t("timeline.tool.todoItems", { n: fmtN(todos.length) }));
  const list = el("div", "tc-todo");
  for (const t of todos.slice(0, 50)) {
    const status = String(t?.status ?? "");
    const row = el("div", `tc-todo-item tc-todo-${TODO_MARK[status] ? status : "other"}`);
    row.append(el("span", "tc-todo-mark", TODO_MARK[status] ?? "・"));
    row.append(el("span", null, String(t?.content ?? "")));
    list.append(row);
  }
  d.lastChild.append(list);
  card.append(d);
}

// このアプリ自身のツール。何をしたかを日本語でそのまま出す（設計メモ 2.2）

function drawPresent(card, head, inp) {
  const cap = String(inp.caption ?? "").trim();
  head.append(cap ? textMain(cap) : pathSpan(inp.path));
  const bits = [["image", "html", "text", "file", "visualization"].includes(inp.kind) ? kindLabel(inp.kind) : String(inp.kind ?? "")];
  if (cap && inp.path) bits.push(shortPath(inp.path, 2));
  head.append(noteSpan(bits.filter(Boolean).join(" · "), inp.path ? String(inp.path) : null));
}

function drawStatus(card, head, inp) {
  head.append(textMain(`→ ${String(inp.status ?? "")}`));
  if (inp.reason) head.append(noteSpan(clip(inp.reason, 80), String(inp.reason)));
}

function drawTitle(card, head, inp) {
  head.append(textMain(`→ ${String(inp.title ?? "")}`));
  if (inp.reason) head.append(noteSpan(clip(inp.reason, 80), String(inp.reason)));
}

function drawFork(card, head, inp) {
  head.append(textMain(inp.title ? `→ ${String(inp.title)}` : t("timeline.tool.forkHere")));
  if (inp.reason) head.append(noteSpan(clip(inp.reason, 80), String(inp.reason)));
}

/** mcp__<server>__<tool>。サーバ名とツール名を分けて見せる */
function drawMcp(card, head, inp, name) {
  const parts = String(name).split("__");
  head.append(el("span", "tc-server", parts[1] ?? ""));
  head.append(textMain(parts.slice(2).join("__") || name));
  const s = summarizeInput(inp);
  if (s) head.append(noteSpan(s));
  // キーと値の格子は「入力」の面の共通部品（renderToolCall が全ツールに入れる）。
  // ply_delegate の中身は client.mjs が依頼と内訳で描く（そちらでは格子も出さない）
}

/** ply_computer（コンピューターの操作）。主役はエージェントが書いた title、座標などの入力は開いた中に */
function drawComputer(card, head, inp, name) {
  const given = String(inp.title ?? "").trim();
  const main = textMain(given || computerToolName(name));
  if (!given) main.dataset.untitled = "1";   // 結果が届いたら、橋が補った題（印の行）に替える
  head.append(main);
}

function drawUnknown(card, head, inp) {
  const s = summarizeInput(inp);
  if (s) head.append(textMain(s));
}

function drawNativeSubagent(card, head, inp) {
  const role = inp.Role ?? inp.role ?? inp.TypeName;
  if (typeof role === "string" && role) head.append(textMain(role));
}

// 動詞で揃える。並んだときに「何をしたか」が縦に読める
const TOOL_LABEL = {
  Bash: t("timeline.tool.label.run"), PowerShell: t("timeline.tool.label.run"), Read: t("timeline.tool.label.read"),
  Write: t("timeline.tool.label.write"), Edit: t("timeline.tool.label.edit"),
  MultiEdit: t("timeline.tool.label.edit"), NotebookEdit: t("timeline.tool.label.edit"),
  Glob: t("timeline.tool.label.find"), Grep: t("timeline.tool.label.grep"),
  Task: t("timeline.tool.label.delegate"), Agent: t("timeline.tool.label.delegate"),
  invoke_subagent: t("timeline.tool.label.nativeSubagent"),
  WebFetch: t("timeline.tool.label.fetch"), WebSearch: t("timeline.tool.label.webSearch"), TodoWrite: "TODO",
  mcp__ply__present: t("timeline.tool.label.present"), mcp__host__present: t("timeline.tool.label.present"),
  mcp__host__set_status: t("timeline.tool.label.status"),
  mcp__host__set_title: t("timeline.tool.label.title"), mcp__host__fork: t("timeline.tool.label.fork"),
  mcp__ply_browser__fill_secret: t("timeline.tool.label.fillSecret"),
};

/** ログイン情報の入力（ply_browser の fill_secret。ADR 0217）。値は入力にも結果にも無い。何を入れたかと、結果の文（項目の名前とサイト）だけ */
function drawFillSecret(card, head, inp) {
  head.append(textMain(inp.field === "username" ? t("timeline.tool.fillSecret.username") : t("timeline.tool.fillSecret.password")));
  if (inp.selector) head.append(noteSpan(clip(String(inp.selector), 40), String(inp.selector)));
}

function toolInputDetail(draw, input) {
  if (draw === drawShell) {
    const text = String(input.command ?? "");
    const lines = lineCount(text);
    return text.includes("\n") || text.length > 160 ? { kind: "command", text, lines } : null;
  }
  if (draw === drawWrite) {
    const content = String(input.content ?? input.CodeContent ?? "");
    return content ? { kind: "diff", changes: [["", content]] } : null;
  }
  if (draw === drawEdit) {
    const before = String(input.old_string ?? input.TargetContent ?? "");
    const after = String(input.new_string ?? input.ReplacementContent ?? "");
    return before || after ? { kind: "diff", changes: [[before, after]] } : null;
  }
  if (draw === drawMultiEdit) {
    const changes = (Array.isArray(input.edits) ? input.edits : [])
      .filter(edit => edit?.old_string || edit?.new_string).slice(0, 10)
      .map(edit => [edit.old_string, edit.new_string]);
    return changes.length ? { kind: "diff", changes, folded: true } : null;
  }
  if (draw === drawTask && input.prompt) return { kind: "prompt", text: String(input.prompt) };
  if (draw === drawTodo && Array.isArray(input.todos) && input.todos.length) return { kind: "todos", items: input.todos };
  return null;
}

const TOOL_DRAW = {
  Bash: drawShell, PowerShell: drawShell,
  Read: drawRead, Write: drawWrite, Edit: drawEdit,
  MultiEdit: drawMultiEdit, NotebookEdit: drawEdit,
  Glob: drawGlob, Grep: drawGrep,
  Task: drawTask, Agent: drawTask,
  invoke_subagent: drawNativeSubagent,
  WebFetch: drawWebFetch, WebSearch: drawWebSearch, TodoWrite: drawTodo,
  mcp__ply__present: drawPresent, mcp__host__present: drawPresent, mcp__host__set_status: drawStatus,
  mcp__host__set_title: drawTitle, mcp__host__fork: drawFork,
  mcp__ply_browser__fill_secret: drawFillSecret,
};

// 対象がファイルのツール（見出しにファイルリンクを添える）と、入力の中でパスを持つキー（エージェントごとに名前が違う）
const FILE_DRAWS = new Set([drawRead, drawWrite, drawEdit, drawMultiEdit]);

// バックエンドが宣言する shape -> 描き方。名前が違っても「何をするツールか」は同じなので、
// Claude 用に書いた描画をそのまま使い回す（入力のキーが違えば summarizeInput へ落ちる）。
const SHAPE_DRAW = {
  shell: drawShell, read: drawRead, write: drawWrite, edit: drawEdit,
  search: drawGrep, delegate: drawTask, web: drawWebFetch, generic: drawUnknown,
};

/**
 * バックエンドから来たツール表示ヒントで TOOL_LABEL / TOOL_DRAW を**補う**。
 * 既に知っている名前は上書きしない（こちらの専用表示のほうが情報量が多い）。
 * @param {{[name:string]: {label?:string, shape?:string}}} hints
 */
export function applyToolHints(hints) {
  for (const [name, hint] of Object.entries(hints ?? {})) {
    if (!name || !hint || typeof hint !== "object") continue;
    if (hint.label && !(name in TOOL_LABEL)) TOOL_LABEL[name] = String(hint.label);
    const draw = SHAPE_DRAW[hint.shape];
    if (draw && !(name in TOOL_DRAW)) TOOL_DRAW[name] = draw;
  }
}

/** Pleiad タスクへの委譲ツール（バックエンドに依らない共通の名前。web/delegate-result.mjs） */
export { isPlyDelegateToolName };

// サブエージェントを呼ぶツールの名前。既定の Task・Agent に、バックエンドの申告（describeBackends の subagentTools）を足す
const DELEGATE_TOOL_NAMES = new Set(["Task", "Agent"]);

/**
 * バックエンドの申告（describeBackends の subagentTools）を委譲のツール名に足す。
 * client.mjs がエージェントの一覧ごとに呼ぶ。足すだけ（申告の集まりは増えていくだけなので）
 */
export function applySubagentTools(names) {
  for (const name of names ?? []) if (name) DELEGATE_TOOL_NAMES.add(String(name));
}

/** 委譲のツール（Task / Agent / 申告されたサブエージェントのツール / ply_delegate）。右端の状態は client.mjs が子の状態で描くので、結果の要約は出さない */
export const isDelegateToolName = (name) => DELEGATE_TOOL_NAMES.has(String(name ?? "")) || isPlyDelegateToolName(name);

// ------------------------------------------------------------ 行頭のアイコンとタブ
//
// ツール種類ごとの 16px の線画（stroke=currentColor）。タブのボタンの小さい絵とも同じ形を使う。

const TIC_PATHS = {
  run:     [["rect", { x: 1.5, y: 2.5, width: 13, height: 11, rx: 2 }], ["path", { d: "M5 6l2.2 2.2L5 10.4M8.6 10.6h3" }]],
  doc:     [["path", { d: "M3.5 2.5h6l3 3v8h-9z" }], ["path", { d: "M9.5 2.5v3h3M6 9h4M6 11.5h4" }]],
  pencil:  [["path", { d: "M10.5 2.8l2.7 2.7L5.5 13.2l-3.4.7.7-3.4z" }]],
  search:  [["circle", { cx: 7, cy: 7, r: 4.5 }], ["path", { d: "M10.5 10.5L14 14" }]],
  person:  [["circle", { cx: 8, cy: 5, r: 3 }], ["path", { d: "M3 13.5c1-2.4 3-3.5 5-3.5s4 1.1 5 3.5" }]],
  globe:   [["circle", { cx: 8, cy: 8, r: 6 }], ["path", { d: "M2 8h12M8 2c-1.8 1.8-1.8 10.2 0 12M8 2c1.8 1.8 1.8 10.2 0 12" }]],
  check:   [["path", { d: "M3 8.5l3.5 3.5L13 5" }]],
  plug:    [["path", { d: "M6 3v4M10 3v4M4.5 7h7v2.5a3.5 3.5 0 01-7 0zM8 13v2.5" }]],
  monitor: [["rect", { x: 1.5, y: 2.5, width: 13, height: 9, rx: 2 }], ["path", { d: "M6 14h4M8 11.5V14" }]],
  gear:    [["circle", { cx: 8, cy: 8, r: 2.2 }], ["path", { d: "M8 2.5v1.8M8 11.7v1.8M2.5 8h1.8M11.7 8h1.8M4.3 4.3l1.3 1.3M10.4 10.4l1.3 1.3M11.7 4.3l-1.3 1.3M5.6 10.4l-1.3 1.3" }]],
  image:   [["rect", { x: 2, y: 3, width: 12, height: 10, rx: 1.5 }], ["circle", { cx: 5.5, cy: 6.5, r: 1.2 }], ["path", { d: "M3 11l3-2.5 3 2.5 3-2.5 2 1.5" }]],
  arrow:   [["path", { d: "M8 2v7M5 6.5L8 9.5l3-3" }], ["path", { d: "M3 11v2.5h10V11" }]],
  lock:    [["rect", { x: 4, y: 7, width: 8, height: 6.5, rx: 1.5 }], ["path", { d: "M5.8 7V5.4a2.2 2.2 0 014.4 0V7" }]],
};

const ticSvg = (kind) => {
  const svg = svgEl("svg", { viewBox: "0 0 16 16", "aria-hidden": "true" });
  for (const [tag, attrs] of TIC_PATHS[kind] ?? TIC_PATHS.gear) svg.append(svgEl(tag, attrs));
  return svg;
};

/** 行頭の 16px の線画の置き場（.tic） */
const tic = (kind) => {
  const holder = el("span", "tic");
  holder.setAttribute("aria-hidden", "true");
  holder.append(ticSvg(kind));
  return holder;
};

// 描き方（TOOL_DRAW で決まる関数）ごとの、行頭のアイコンと主タブ。
// tab:null は 1 面だけのツール（TODO）。タブを出さず、生の JSON だけ小さな折りたたみで残す。
// i18n-dynamic: timeline.tool.tab.
const DRAW_FACE = new Map([
  [drawShell,     { icon: "run",     tab: "output"  }],
  [drawRead,      { icon: "doc",     tab: "content" }],
  [drawWrite,     { icon: "pencil",  tab: "content" }],
  [drawEdit,      { icon: "pencil",  tab: "diff"    }],
  [drawMultiEdit, { icon: "pencil",  tab: "diff"    }],
  [drawGrep,      { icon: "search",  tab: "result"  }],
  [drawGlob,      { icon: "search",  tab: "result"  }],
  [drawTask,      { icon: "person",  tab: "result"  }],
  [drawNativeSubagent, { icon: "person", tab: "result" }],
  [drawWebFetch,  { icon: "globe",   tab: "result"  }],
  [drawWebSearch, { icon: "globe",   tab: "result"  }],
  [drawComputer,  { icon: "monitor", tab: "screen"  }],
  [drawTodo,      { icon: "check",   tab: null      }],
  [drawMcp,       { icon: "plug",    tab: "output"  }],
  [drawPresent,   { icon: "image",   tab: "output"  }],
  [drawStatus,    { icon: "gear",    tab: "output"  }],
  [drawTitle,     { icon: "gear",    tab: "output"  }],
  [drawFork,      { icon: "gear",    tab: "output"  }],
  [drawFillSecret,{ icon: "lock",    tab: "output"  }],
  [drawUnknown,   { icon: "gear",    tab: "output"  }],
]);

const tabButton = (label, iconKind) => {
  const b = el("button", null, label);
  b.type = "button";
  b.setAttribute("role", "tab");
  b.setAttribute("aria-selected", "false");
  b.prepend(ticSvg(iconKind));
  return b;
};

/** 「主面 ⇄ 入力」の 2 面の切り替え。タブと面の .on を同じ index で揃える */
function selectPane(card, which) {
  const tabs = card.querySelector(".tc-tabs");
  if (!tabs) return;
  const [bMain, bInput] = tabs.querySelectorAll("button");
  const main = card.querySelector(".tc-pane-main"), input = card.querySelector(".tc-pane-input");
  const onMain = which === "main";
  bMain?.classList.toggle("on", onMain);    bMain?.setAttribute("aria-selected", String(onMain));
  bInput?.classList.toggle("on", !onMain);  bInput?.setAttribute("aria-selected", String(!onMain));
  main?.classList.toggle("on", onMain);     input?.classList.toggle("on", !onMain);
}

let paneSeq = 0;
const wireTabs = (tabs, buttons, panes, onPick) => {
  panes.forEach((p, i) => {
    if (!p.id) p.id = `tc-pane-${++paneSeq}`;
    if (!buttons[i].id) buttons[i].id = `tc-tab-${p.id}`;
    buttons[i].setAttribute("aria-controls", p.id);
    p.setAttribute("aria-labelledby", buttons[i].id);
  });
  const pick = (i) => {
    onPick?.();
    buttons.forEach((x, j) => { x.classList.toggle("on", x === buttons[i]); x.setAttribute("aria-selected", String(x === buttons[i])); });
    panes.forEach((p, j) => p.classList.toggle("on", j === i));
  };
  buttons.forEach((b, i) => {
    b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); pick(i); };
    // タブの並びは ← → で移る（APG の tabs）
    b.onkeydown = (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault(); e.stopPropagation();
      const j = (i + (e.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length;
      buttons[j].focus(); pick(j);
    };
  });
};

/** 「入力」タブの中身: キーと値の格子 ＋ 生の入力 JSON の折りたたみ（結果の生テキスト/JSON もこの中に追記する） */
function rawJsonFold(inp) {
  const json = el("details", "tc-fold tc-json");
  json.append(el("summary", null, t("timeline.tool.rawJson")));
  const jsonBody = el("div", "tc-json-body");
  jsonBody.append(el("div", "tc-section-label", t("timeline.tool.input")));
  const inputBody = el("div", "tc-input");
  inputBody.innerHTML = codeBlock(JSON.stringify(inp, null, 2), "json");
  jsonBody.append(inputBody);
  json.append(jsonBody);
  return json;
}

function fillInputPane(pane, inp, raw) {
  const box = el("div", "tc-inp");
  // 委譲は client.mjs が依頼と内訳を描く（キーと値の格子にしない。drawMcp と同じ判断）
  if (!isDelegateToolName(raw)) {
    const kv = kvGrid(inp);
    if (kv) box.append(kv);
  }
  box.append(rawJsonFold(inp));
  pane.append(box);
}

// ---------------------------------------------------------------- 時刻の詳細

/** 行の外のクリック・Esc で、開いている時刻のポップオーバーを全部しまう（同時に 1 枚だけ） */
let whenCloserBound = false;
function ensureWhenCloser() {
  if (whenCloserBound || typeof document?.addEventListener !== "function") return;
  whenCloserBound = true;
  const closeAll = (e) => {
    if (e?.type === "click" && e.target?.closest?.(".tc-time")) return;
    if (e?.type === "keydown" && e.key !== "Escape") return;
    for (const tc of document.querySelectorAll?.(".tc.show-when") ?? []) {
      tc.classList.remove("show-when");
      tc.querySelector(".tc-time")?.setAttribute("aria-expanded", "false");
    }
  };
  document.addEventListener("click", closeAll);
  document.addEventListener("keydown", closeAll);
}

let measuringBatch = 0;
const timeMeasurements = new Set();
const timeWidth = card => {
  const res = card.querySelector(".tc-res"), btn = card.querySelector(".tc-time");
  return (res?.getBoundingClientRect?.().width ?? 0) + (btn?.getBoundingClientRect?.().width ?? 0);
};
/** During history restoration, read all tool widths before writing any of them. */
export function batchToolMeasurements(fn) {
  measuringBatch++;
  try { return fn(); }
  finally {
    if (!--measuringBatch) {
      const widths = [...timeMeasurements].filter(card => card.isConnected).map(card => [card, timeWidth(card)]);
      timeMeasurements.clear();
      for (const [card, width] of widths) card.style.setProperty("--res-w", `${width}px`);
    }
  }
}

/**
 * 行の右端の時刻ボタン（HH:MM）とポップオーバーを、card.toolStarted / toolEnded / toolExitCode の今の分に書き直す。
 * 始まりの時刻が無い（古い履歴）なら、ボタンもポップオーバーも出さない
 */
function updateWhen(card) {
  if (!card?.querySelector) return;
  card.updateWhen = () => updateWhen(card);   // markRunning などが後から時刻を載せたとき書き直せるように
  const start = card.toolStarted, end = card.toolEnded, code = card.toolExitCode;
  let btn = card.querySelector(".tc-time");
  if (!Number.isFinite(start)) {
    btn?.remove();
    card.classList.remove("show-when");
    card.querySelector(".tc-when-pop")?.replaceChildren();
    return;
  }
  const parts = [t("timeline.tool.when.start", { time: toolTimeLong(start) })];
  if (Number.isFinite(end)) {
    parts.push(t("timeline.tool.when.end", { time: toolTimeLong(end) }));
    const dur = Number(toolDuration(end - start));
    if (Number.isFinite(dur)) parts.push(t("timeline.tool.when.duration", { n: fmt.number(dur) }));
    if (code != null) parts.push(t("timeline.tool.when.exitCode", { code }));
  }
  const head = card.querySelector(".tc-head");
  if (head) head.title = parts.join(" · ");
  card.querySelector(".tc-when-pop")?.replaceChildren(...parts.map((p) => el("span", null, p)));
  if (!btn) {
    btn = el("button", "tc-time");
    btn.type = "button";
    btn.setAttribute("aria-label", t("timeline.tool.when.detail"));
    btn.setAttribute("aria-haspopup", "dialog");
    btn.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();   // summary の開閉を引かない
      const tc = btn.closest(".tc");
      const doc = tc?.ownerDocument;
      for (const o of doc?.querySelectorAll?.(".tc.show-when") ?? []) {
        if (o !== tc) { o.classList.remove("show-when"); o.querySelector(".tc-time")?.setAttribute("aria-expanded", "false"); }
      }
      const show = tc.classList.toggle("show-when");
      btn.setAttribute("aria-expanded", String(show));
      if (show) {
        // fixed 配置（まとまりの .in が overflow:hidden で切るため）。ボタンの右に揃え、左端は 8px 空ける
        const pop = tc.querySelector(".tc-when-pop");
        const r = btn.getBoundingClientRect?.();
        if (pop && r) {
          const w = pop.getBoundingClientRect?.().width ?? 0;
          pop.style.top = `${r.bottom + 4}px`;
          pop.style.left = `${Math.max(8, r.right - w)}px`;
        }
      }
    };
    ensureWhenCloser();
    const chev = card.querySelector(".tc-line > .tc-chev");
    if (chev) chev.before(btn); else card.querySelector(".tc-line")?.append(btn);
  }
  btn.textContent = toolTimeShort(start);
  btn.setAttribute("aria-expanded", String(card.classList.contains("show-when")));
  card.querySelector(".tc-when-pop")?.setAttribute("role", "dialog");
  // 重ねた矢印（.tc-go）は「値の列」の幅から位置を引く。時刻ボタンが値の列の右に居るので、分だけ --res-w を広げる
  const res = card.querySelector(".tc-res");
  if (res) {
    if (measuringBatch) timeMeasurements.add(card);
    else card.style.setProperty("--res-w", `${timeWidth(card)}px`);
  }
}

/**
 * ツール呼び出しを 1 行にし、開くとツールごとの中身（差分・出力・ファイル一覧・生の入力）を読めるようにする。
 * 1 行は「アイコン・動詞・主役・補足・右端に失敗の印と時刻・開閉の印」。結果の要約は行に出さない（開いた中身が語る）。
 * 開いた中身は「主面 ⇄ 入力」の 2 枚のタブ（1 面だけのツールはタブなし）。
 * @param {string} name ツール名（モデル由来。信用しない）
 * @param {object} input ツール入力（同上）
 * @param {{id?:string, open?:boolean, compact?:boolean, at?:number|string, startedAt?:number|string, endAt?:number|string, lazyInput?:object}} [opts]
 *        id: tool_use_id を data 属性に持たせる（後から結果を突き合わせるため）
 *        open: 折りたたみを開いた状態で作る / compact: 余白を詰める
 *        at・startedAt: 始まりの時刻（サーバーの時計か ISO）/ endAt: 終わりの時刻
 *        lazyInput: input が頭だけのとき（ADR 0335）の { sessionId, id, sig, size?, change? }（web/tool-input-lazy.mjs の lazyInputOf）。
 *          行は頭だけの input で描き、開かれたら全文を取って開いた中身を描き直す。change は行の右端の量をサーバーが全文から数えたもの
 * @returns {HTMLElement}
 */
export function renderToolCall(name, input, opts) {
  const raw = String(name ?? "");
  const inp = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const o = opts ?? {};

  const card = el("div", "tc");
  card.projectTool = o.projectTool;
  card.dataset.tool = raw; // dataset は属性値。中身は解釈されない
  if (o.id != null) card.dataset.id = String(o.id);
  if (o.compact) card.classList.add("tc-compact");
  // 時刻はサーバーの時計（ms か ISO）で来るので、この画面の時計に直して持つ（web/server-clock.mjs）
  card.toolStarted = localTime(o.startedAt) ?? localTime(o.at);
  card.toolEnded = localTime(o.endAt);
  card.toolExitCode = null;

  const details = el("details", "tc-fold tc-details");
  details.open = Boolean(o.open);
  const head = el("summary", "tc-head");
  const body = el("div", "tc-details-body");
  card.toolPaneChosen = Boolean(o.open);
  details.addEventListener("toggle", () => { if (details.open) card.toolPaneChosen = true; });
  details.append(head, body);
  card.append(details);
  // 時刻の詳細のポップオーバー（summary の外・行の面とは別の面。押しても行は開かない）
  card.append(el("div", "tc-when-pop"));

  // 1 行目は tc-line に積む（失敗の要点・委譲の行き先は、その下の行として head に足す）
  const line = el("span", "tc-line");
  head.append(line);
  const computer = isComputerTool(raw);
  if (computer) card.classList.add("tc-computer");

  // 描き分け。対象がファイルのツールは、バックエンドごとに違うパスのキーを file_path に揃えて渡す
  // （押すと右パネル、右クリックで操作。docs/design-system.md「ファイルの操作」）
  const draw = TOOL_DRAW[raw] ?? (computer ? drawComputer : raw.startsWith("mcp__") ? drawMcp : drawUnknown);
  const drawInputOf = (source) => {
    const given = source && typeof source === "object" && !Array.isArray(source) ? source : {};
    if (!FILE_DRAWS.has(draw) || given.file_path) return given;
    const target = FILE_KEYS.map((k) => given[k]).find((v) => typeof v === "string" && v)
      ?? (Array.isArray(given.files) ? given.files.find((p) => typeof p === "string" && p) : null);
    return target ? { ...given, file_path: target } : given;
  };

  const runKind = draw === drawRead ? "read" : draw === drawGrep || draw === drawGlob ? "search"
    : draw === drawWebFetch || draw === drawWebSearch ? "search" : draw === drawEdit || draw === drawWrite ? "write" : "run";
  // i18n-dynamic: activity.tool.
  card.runningVerb = t(`activity.tool.${runKind}`);
  const face = DRAW_FACE.get(draw) ?? { icon: "gear", tab: "output" };
  line.append(tic(face.icon));
  line.append(el("span", "tc-label", TOOL_LABEL[raw] ?? (computer ? computerVerb(raw) : raw.startsWith("mcp__") ? "MCP" : clip(raw, 24))));

  // 開いた中身: 主面（.tc-pane-main）＋「入力」の面（.tc-pane-input）。1 面だけのツールはタブを出さない。
  // 入力が印（lazyInput）のときは、頭だけの入力で 1 度描き、行が開かれたら全文を取って同じ関数で body を描き直す（下の fillLazy）。
  // target は 1 行目の面（描き直すときは捨てる行を渡す。行そのものは頭だけの入力で描いたまま変えない）
  const fillBody = (source, target, deferred = false) => {
    const dInp = drawInputOf(source);
    card.toolInput = dInp;
    const projectInput = (pane, input) => {
      card.toolRawOutput = el("div");
      card.toolRawOutput.style.display = "contents";
      o.projectTool.toolInput(pane, input, card.toolRawOutput, isDelegateToolName(raw), Boolean(face.tab), deferred);
    };
    const paneMain = el("div", "tc-pane tc-pane-main on");
    paneMain.setAttribute("role", "tabpanel");
    if (face.tab) {
      const paneInput = el("div", "tc-pane tc-pane-input");
      paneInput.setAttribute("role", "tabpanel");
      paneMain.tcInputPane = paneInput;
      const tabs = el("div", "seg tc-tabs");
      tabs.setAttribute("role", "tablist");
      tabs.setAttribute("aria-label", t("timeline.tool.content"));
      const bMain = tabButton(t(`timeline.tool.tab.${face.tab}`), face.icon);
      const bInput = tabButton(t("timeline.tool.tab.input"), "arrow");
      tabs.append(bMain, bInput);
      wireTabs(tabs, [bMain, bInput], [paneMain, paneInput], () => { card.toolPaneChosen = true; });
      body.append(tabs, paneMain, paneInput);
      // 「入力」の面: キーと値の格子 ＋ 生の入力 JSON の折りたたみ（コンピューター操作は題を除く）
      const kvInp = draw === drawComputer
        ? Object.fromEntries(Object.entries(dInp).filter(([k]) => k !== "title")) : dInp;
      if (o.projectTool) projectInput(paneInput, kvInp);
      else fillInputPane(paneInput, kvInp, raw);
    } else {
      body.append(paneMain);
    }

    const detail = o.projectTool && toolInputDetail(draw, dInp);
    if (o.projectTool) {
      draw(null, target, dInp, raw);
      if (detail) {
        const holder = el("div");
        holder.style.display = "contents";
        const pane = detail.kind === "prompt" || detail.kind === "command" ? paneMain.tcInputPane ?? paneMain : paneMain;
        pane.append(holder);
        o.projectTool.toolDetails(holder, detail, deferred);
      }
    } else draw(paneMain, target, dInp, raw);
    // 1 面だけのツール（TODO）はタブを出さず、描いた中身の後ろに生の JSON の小さな折りたたみを残す
    if (!face.tab) {
      if (o.projectTool) projectInput(paneMain, dInp);
      else paneMain.append(rawJsonFold(dInp));
    }
    // 主面が空なら「入力」を既定にする（差分・一覧が主面に入ったツールは主タブが既定）
    card.toolHasInputContent = o.projectTool ? detail?.kind === "diff" || detail?.kind === "todos"
      : Boolean(paneMain.querySelector(".tc-diff, .tc-todo, .tc-batch"));
    selectPane(card, card.toolHasInputContent ? "main" : "input");

    card.toolChange = toolChange(raw, dInp);
    if (draw === drawShell) {
      card.shellCommand = String(dInp.command ?? "");
      card.shellPrompt = raw === "PowerShell" ? "PS> " : "$ ";
      if (o.projectTool) {
        const terminal = terminalView();
        terminal.classList.add("tc-res-view");
        paneMain.append(terminal);
        card.paintTerminal = o.projectTool.terminal(terminal, deferred);
        card.paintTerminal({ command: card.shellCommand, prompt: card.shellPrompt, running: true });
      } else paneMain.append(termView(card.shellCommand, card.shellPrompt, "", null, true));
    }
  };
  fillBody(inp, line, o.deferred);

  // 入力の大きい中身が印のとき: 行の右端の量（−N +M）はサーバーが全文から数えて印に添えている。閉じた見た目は頭だけの入力で足りる
  const lazy = isLazyInput(o.lazyInput) ? o.lazyInput : null;
  if (lazy) {
    if ("change" in lazy) card.toolChange = lazy.change ?? null;
    card.toolInputLazy = true;
    let state = "idle";   // idle（まだ）| loading | done
    const fillLazy = () => {
      if (state !== "idle") return;
      state = "loading";
      body.querySelector(":scope > .tc-lazy-note")?.remove();   // 前に失敗した印が残っていれば外す
      card.classList.add("tc-lazy-loading");
      const note = el("div", "tc-lazy-note", o.projectTool ? null : t("timeline.tool.inputLoading"));
      note.setAttribute("role", "status");
      body.prepend(note);
      const paintNote = o.projectTool?.toolLoad(note);
      const retry = () => { note.remove(); fillLazy(); };
      paintNote?.({ failed: false, retry });
      fetchToolInput(lazy).then((full) => {
        // 描き直す前に、いま開いている面を覚える（取っている間に人が切り替えたかもしれない）
        const onInput = Boolean(body.querySelector(".tc-pane-input.on"));
        body.replaceChildren();
        fillBody(full, el("span"));
        if (card.toolPaneChosen) selectPane(card, onInput ? "input" : "main");
        // 結果は描き直した body の外に残っていない（出力・端末面は body の中）。覚えている結果を積み直す
        if (card.toolResult !== undefined) applyToolResult(card, card.toolResult);
        card.toolInputLazy = false;
        card.classList.remove("tc-lazy-loading");
        state = "done";
      }).catch(() => {
        state = "idle";
        card.classList.remove("tc-lazy-loading");
        note.setAttribute("role", "alert");
        if (paintNote) paintNote({ failed: true, retry });
        else {
          const button = el("button", "btn btn-quiet", t("timeline.tool.inputRetry"));
          button.type = "button";
          button.onclick = retry;
          note.replaceChildren(el("span", null, t("timeline.tool.inputFailed")), button);
        }
      });
    };
    details.addEventListener("toggle", () => { if (details.open) fillLazy(); });
    if (o.open) fillLazy();
  }

  // 右端: 結果（走っている間は弧と経過秒。web/tool-bundle.mjs）。時刻のボタン。開閉の印
  line.append(el("span", "tc-res", raw === "invoke_subagent" && !o.history ? t("timeline.result.subagentRunning") : ""));
  updateWhen(card);
  line.append(chevron());
  return card;
}

// -------------------------------------------------------------- ツールの結果

/** 結果の形は SDK の生ブロックだったり history.mjs の {text} だったりする。文字列に均す */
function resultText(r) {
  if (r == null) return "";
  if (typeof r === "string") return r;
  if (Array.isArray(r)) return r.map(resultText).filter(Boolean).join("\n");
  if (typeof r === "object") {
    if (typeof r.text === "string") return r.text;
    if (r.content != null) return resultText(r.content);
    if (Object.keys(r).some(k => !["isError", "is_error", "truncated", "at", "endAt", "images"].includes(k))) return toJson(r);
  }
  return "";
}

/** 終了コード。出力の中の「Exit code 1」「exit status 2」「exited with code 3」の最後のもの。分からなければ null */
export function exitCodeOf(body) {
  let code = null;
  for (const m of String(body ?? "").matchAll(/\bexit(?:ed)?(?: with)?(?: status| code)?[:\s]+(\d{1,3})\b/gi)) code = Number(m[1]);
  return code;
}

/** 失敗の要点の 1 行。出力の中の Error: などの行、無ければ最後の空でない行 */
export function failureLine(body) {
  const lines = String(body ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "";
  const hit = lines.find((l) => /^(?:[\w.]*Error\b|error\b|fatal\b|FAIL\b|Traceback|panic\b|npm ERR!)/.test(l));
  return clip(hit ?? lines.at(-1), 200);
}

/** 実行の出力の端末面（両テーマ共通の暗い面 .tc-term）。「$ コマンド」＋出力、末尾に判明した終了コード */
function termView(command, prompt, body, exitCode, running = false) {
  const box = terminalView();
  box.classList.add("tc-res-view");
  return updateTerminal(box, { command, prompt, output: clip(String(body ?? "").replace(/^\n+/, ""), 20000), exitCode, running });
}

/** 検索・探すの結果: 全部がファイルのパスなら、ファイルリンクの一覧。そうでなければ null */
function fileList(text, project, deferred) {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^(Found \d+|No (matches|files) found|\(?[Tt]runcated)/.test(l));
  if (!lines.length || lines.some((l) => !looksLikePath(l))) return null;
  const list = el("ul", "tc-res-view tc-files");
  if (project) {
    project(list, lines.map(full => {
      const ref = !/[<>"|*?]/.test(full) ? fileReference(full) : null;
      return { full, short: shortPath(full, 4), path: ref?.path, line: ref?.line };
    }), deferred);
    return list;
  }
  for (const l of lines.slice(0, 40)) {
    const li = el("li");
    li.append(pathSpan(l, 4));
    list.append(li);
  }
  if (lines.length > 40) list.append(el("li", "tc-diff-more", t("timeline.tool.diffMore", { count: lines.length - 40, n: fmtN(lines.length - 40) })));
  return list;
}

/**
 * ply_computer の行の仕上げ: 題（入力に無ければ橋が補ったもの）・対象のアプリ（と確認なしの自動許可）・撮った画面のサムネイル・
 * まとめて実行した動作の内訳。撮った画面は結果の images（/computer-shot/…）から読み、行の右端に置く
 */
function decorateComputerRow(node, head, resEl, info, result, deferred) {
  const main = head.querySelector(".tc-main");
  if (main && info.title && main.dataset.untitled === "1") main.textContent = info.title;
  const bits = [];
  if (info.app) bits.push(info.app);
  // 確認なし・すべて許可のときの、そのアプリのターンで最初の呼び出し（「許可 · 確認なしのため自動」）
  // i18n-dynamic: timeline.computer.grant.
  if (info.grant) bits.push(t(`timeline.computer.grant.${info.grant}`));
  if (bits.length) {
    let note = [...head.querySelectorAll(".tc-note")].find((n) => !n.classList.contains("tc-said"));
    if (!note) { note = el("span", "tc-note"); head.querySelector(".tc-line")?.querySelector(".tc-res")?.before(note); }
    note.textContent = bits.join(" · ");
    note.title = bits.join(" · ");
  }
  if (resEl && info.state !== "stopped") {
    const title = main?.textContent ?? "";
    for (const shot of shotsOf(result).slice(0, 1)) resEl.prepend(shotButton(shot, { title, app: info.app ?? "" }));
  }
  if (info.actions.length) {
    const actions = info.actions.map(a => {
      const state = a.state === "failed" ? t("timeline.result.failed") : a.state === "stopped" ? reasonShort(a.reason) : "";
      return { label: computerVerb(COMPUTER_PREFIX + String(a.tool ?? "")), detail: [a.app, state].filter(Boolean).join(" · ") };
    });
    const pane = node.querySelector(".tc-pane-main") ?? node.querySelector(".tc-details-body") ?? node;
    if (node.projectTool) {
      const target = el("div", "tc-computer-result");
      target.style.display = "contents";
      pane.prepend(target);
      node.projectTool.toolResultDetails(target, { actions }, deferred);
      return;
    }
    const rows = el("div", "tc-kv tc-batch");
    for (const { label, detail } of actions) {
      rows.append(el("span", "k", label), el("span", "v", detail));
    }
    pane.prepend(rows);
  }
}

function showToolReason(node, head, reason, deferred) {
  if (node.projectTool) {
    const target = el("span", "tc-result-reason");
    target.style.display = "contents";
    head.append(target);
    node.projectTool.toolResultDetails(target, { reason }, deferred);
    return;
  }
  const { text, stopped, unverified } = reason;
  const line = el("span", unverified ? "tc-errline tc-reason tc-unv-line" : stopped ? "tc-errline tc-reason" : "tc-errline", text);
  line.title = text;
  if (unverified) line.append(" ", unverifiedOpenLink());
  head.append(line);
}

/**
 * renderToolCall が作った要素に結果を反映する。**全文は出さない。**
 * 右端に要約、失敗は太字の「✕ 失敗 · exit 1」と要点の 1 行。開いた中はツールごとの見せ方で、生の出力は「入力・出力（JSON）」の奥。
 * @param {HTMLElement} node renderToolCall の戻り
 * @param {{text?:string, isError?:boolean, truncated?:boolean}|string|null} result
 * @returns {HTMLElement} node
 */
export function applyToolResult(node, result, deferred = false) {
  if (!node || typeof node.querySelector !== "function") return node;

  // 入力の全文を取り直して開いた中身を描き直すとき（renderToolCall の fillLazy）に、積み直せるよう結果を覚える
  node.toolResult = result;
  node.restoreToolRow?.();
  if (node.querySelector(".tc-details")?.open) node.toolPaneChosen = true;
  // 呼び直されても二重に付かないよう、前回の結果を落としてから積む
  const previousResult = new Set(node.querySelectorAll(".tc-out, .tc-preview, .tc-res-view, .tc-result-reason, .tc-computer-result, .tc-batch, .tc-errline"));
  // The raw output may already be filled while its input tab is still waiting for the history batch to commit.
  for (const old of node.toolRawOutput?.querySelectorAll(".tc-out") ?? []) previousResult.add(old);
  for (const old of previousResult) {
    if (old.parentElement?.classList.contains("tc-result-reason") || old.parentElement?.classList.contains("tc-computer-result")) continue;
    if (!old.classList.contains("tc-term")) old.remove();
  }
  // 結果が届いたなら承認は決着している（別の端末で押した・自動で通った・中断）。行を置き換えていた承認カードは外して行を戻す
  const pending = node.querySelector(".tc-appr, .tc-lockwait");
  if (pending) {
    pending.remove();
    const shell = node.querySelector(".tc-details");
    if (shell) shell.hidden = false;
  }
  node.classList.remove("tc-error", "tc-done", "tc-running", "tc-waiting", "tc-stopped", "tc-unverified");
  if (node.dataset) node.dataset.stopReason = "";
  const resEl = node.querySelector(".tc-res");
  if (resEl) { resEl.textContent = ""; resEl.className = "tc-res"; resEl.paint = null; delete resEl.dataset.sig; }
  if (result == null) return node;

  const head = node.querySelector(".tc-head") ?? node;
  const tool = node.dataset?.tool ?? "";
  const body = resultText(result);
  node.toolResultText = body;
  // 人が承認を拒否したツールは失敗ではない（✕ にせず、見出しの「✕ n」にも数えない。web/client.mjs の rowApprovalCard が印を付ける）
  const denied = node.dataset?.denied === "1";
  // コンピューターの操作は、止めた・断った・待っているを失敗に数えない（印の行の state。ADR 0073）
  const computer = isComputerTool(tool) ? computerInfo(result) : null;
  const isError = (computer ? computer.state === "failed" : Boolean(result?.isError ?? result?.is_error)) && !denied;
  const cut = Boolean(result?.truncated);
  const delegate = isDelegateToolName(tool);
  const draw = TOOL_DRAW[tool];

  node.classList.add(isError ? "tc-error" : "tc-done");
  if (computer?.state === "stopped") { node.classList.add("tc-stopped"); node.dataset.stopReason = computer.reason ?? ""; }
  if (resEl) {
    if (isError) {
      // 失敗は記号と太字で。色は付けない（差し色は「あなたを待っている」だけ）
      const code = computer ? null : exitCodeOf(body);
      resEl.className = "tc-res tc-res-err";
      resEl.textContent = code != null && code !== 0 ? t("timeline.result.failedExit", { code }) : t("timeline.result.failed");
      const why = failureLine(body);
      if (why && !delegate) showToolReason(node, head, { text: why }, deferred);
    } else if (denied) {
      resEl.textContent = t("chat.approval.denied");
    } else if (tool === "invoke_subagent") {
      resEl.textContent = t("timeline.result.subagentCompleted");
    } else if (computer) {
      // 止めた（Esc・止める・ロック・禁止・拒否）は ✕ にせず、止めた印と短い理由。理由の 1 文は行の下に
      if (computer.state === "stopped") {
        resEl.replaceChildren(stopMark(), el("span", null, reasonShort(computer.reason)));
        const why = reasonLong(computer.reason, computer.app) ?? failureLine(body);
        if (why) showToolReason(node, head, { text: why, stopped: true }, deferred);
      } else if (computer.state === "waiting") resEl.textContent = t("timeline.computer.waiting");
      else if (computer.unverified) {
        // wait_until の問いを確かめられなかった（docs/computer-use.md）。弱い印「未確認」と理由の 1 文・設定へのリンク。失敗にも止めたにも数えない
        const why = unverifiedText(computer.unverified, resetDateText(computer.unverified.resetAt));
        resEl.replaceChildren(unverifiedMark());
        showToolReason(node, head, { text: why, unverified: true }, deferred);
        node.classList.add("tc-unverified");
      }
    }
    // 成功した行の右端は空のまま。結果の要約（「N 行」「N 件」）は行に出さない——開いた中身が語る（v4）
  }

  if (computer) decorateComputerRow(node, head, resEl, computer, result, deferred);

  // 時刻の詳細: 終わりの時刻（サーバーが結果に付けた at、履歴は正規化の endAt）と終了コードを覚えて書き直す
  node.toolEnded = localTime(result?.at ?? result?.endAt) ?? node.toolEnded;
  // 終了コードは実行系ツールの非 0 だけ（他のツールの出力に "exit 1" が含まれていても関係ない）
  const shellCode = draw === drawShell ? exitCodeOf(body) : null;
  node.toolExitCode = shellCode !== null && shellCode !== 0 ? shellCode : null;
  updateWhen(node);

  // 開いた中。出力の見せ方はツール別（実行 = 端末面、検索・探す = ファイル一覧）。主タブの面へ。
  // 生の出力は「入力」の面の折りたたみの奥（ply_delegate の振り分けの JSON・実行の生テキスト）
  const detailsBody = node.querySelector(".tc-details-body");
  const mainPane = node.querySelector(".tc-pane-main") ?? detailsBody;
  const exitCode = exitCodeOf(body);
  const terminal = node.querySelector(".tc-term");
  const view = draw === drawShell ? (terminal
    ? paintToolTerminal(node, terminal, { command: node.shellCommand, prompt: node.shellPrompt, output: clip(body, 20000), exitCode })
    : termView(node.shellCommand, node.shellPrompt, body, exitCode))
    : !body.trim() ? null
    : (draw === drawGlob || draw === drawGrep) ? fileList(body, node.projectTool?.toolFiles, deferred) : null;
  if (view && mainPane && view.parentNode !== mainPane) mainPane.append(view);

  const output = el("div", "tc-out");
  if (node.projectTool) node.projectTool.toolResult(output, body, cut, deferred);
  else {
    output.append(el("div", "tc-section-label", cut ? t("timeline.result.outputPartial") : t("timeline.result.output")));
    const code = el("div", "tc-output");
    code.innerHTML = codeBlock(body || t("timeline.result.empty"), "");
    output.append(code);
  }
  // 処理済みの見せ方があるツール（端末面・ファイル一覧）と ply_delegate（内訳の描きは client.mjs）は、
  // 生の出力を「入力」の面の折りたたみの奥へ。それ以外は主タブの面にそのまま（読む = 内容、委譲 = 結果のレポート）
  const raw = node.toolRawOutput ?? node.querySelector(".tc-json-body");
  const intoFold = Boolean(view) || (isPlyDelegateToolName(tool) && !isError);
  if (raw && intoFold) raw.append(output);
  else if (mainPane) mainPane.append(output);
  else (detailsBody ?? node).append(output);
  // Only unopened cards follow arriving results; a person keeps the pane they opened.
  const hasResult = Boolean(body.trim() || result?.images?.length);
  const plan = tool === "ExitPlanMode" && !isError;
  if (!node.toolPaneChosen) selectPane(node, !plan && (hasResult || node.toolHasInputContent) ? "main" : "input");
  if (isError && mainPane && !intoFold) mainPane.prepend(output);
  for (const img of computer ? [] : result?.images ?? []) {
    const src = presentImg(img.url ?? img.dataUri ?? "");
    if (!src) continue;
    const preview = el("div", "tc-preview");
    const file = img.path ? fileReference(String(img.path)) : src.startsWith("/local-file?") ? fileReference(src) : null;
    if (node.projectTool) {
      node.append(preview);
      node.projectTool.toolImage(preview, { src, caption: img.caption, path: file?.path }, deferred);
      continue;
    }
    const picture = document.createElement("img");
    picture.setAttribute("src", src);
    picture.setAttribute("alt", img.caption || t("timeline.result.generatedImage"));
    picture.setAttribute("loading", "lazy");
    preview.append(picture);
    // 保存先が分かる画像（Codex の savedPath、/local-file の URL）はパスを持たせ、所在の一行を添える
    if (file) {
      picture.dataset.filePath = file.path;
      const where = el("div");
      where.innerHTML = whereHtml(file.path);
      preview.append(where);
    }
    node.append(preview);
  }
  return node;
}

function paintToolTerminal(node, terminal, props) {
  if (node.paintTerminal) node.paintTerminal(props);
  else updateTerminal(terminal, props);
  return terminal;
}
