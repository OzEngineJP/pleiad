import { withoutVisualizeReferences } from './visualize-reference.mjs';
import { fileReference, looksLikePath } from './file-reference.mjs';
import * as markdown from './md-render.mjs';
import { safeUrl } from './md-render.mjs';
export { codeFenceMask, langFromPath, plainTextHtml, visualLines } from './md-render.mjs';

import { el, chevron } from "./dom.mjs";
import { fmt, t } from "./i18n.mjs";
import { terminalView } from "./terminal.mjs";
import { localTime, toolTimeShort, toolTimeLong, toolDuration } from "./server-clock.mjs";
import { clock } from "./tool-bundle.mjs";
import { show } from "./motion.mjs";
import { delegateResult, delegateTaskId, isPleiadDelegateToolName } from './delegate-result.mjs';
import { isAutoRouting, parseRoutingFailure, pinnedFacts, routingFacts, routingLine } from './delegation-routing-view.mjs';
import { COMPUTER_PREFIX, isComputerTool, computerToolName, computerVerb, computerInfo, reasonShort, reasonLong, shotsOf, openShotFrom, unverifiedText } from './computer-use.mjs';
import { resetDateText } from './plus-key-row.mjs';
import { FILE_KEYS } from './file-keys.mjs';
import { lineCount, changeOf } from './tool-change.mjs';
import { isLazyInput, fetchToolInput } from './tool-input-lazy.mjs';
import { setHostHtml } from './md-decorations.mjs';

export const renderMarkdown = (source) => markdown.renderMarkdown(source, { t });
/** refs: 発言へのリンクを行き先の名前にし、引用カードの置き場を作る（発言の本文だけ。web/md-render.mjs） */
export const renderMarkdownBlocks = (source, refs = false, refHostId) => markdown.renderMarkdownBlocks(source, { t, refs, refHostId });
export const codeBlock = markdown.codeBlock;
export const renderMarkdownStreamBlocks = (source, cache, final) => markdown.renderMarkdownStreamBlocks(source, { t, cache, final });
export const whereHtml = (path) => markdown.whereHtml(path, t);
export const presentImg = (url) => markdown.presentImg(url, globalThis.location?.origin);

/**
 * 会話の可視化の参照は別のカードで描く。本文はページと同じ Markdown の描画を使う。
 * refs: 発言へのリンクを行き先の名前にし、引用カードの置き場を作る（発言の本文だけ。検索の結果などには渡さない）
 */
export function renderAssistantMarkdown(src, savedReferences, refs = false, refHostId) {
  return markdown.renderMarkdown(withoutVisualizeReferences(src, savedReferences), { t, refs, refHostId });
}

/** 流れている返事のブロックごとの HTML（web/stream-paint.mjs が差分で描く）。結果を連ねると renderAssistantMarkdown と同じ */
export function renderAssistantStreamBlocks(src, cache, final) {
  return renderMarkdownStreamBlocks(withoutVisualizeReferences(src), cache, final);
}

/** ほかのホストの会話の画像（/local-file・/present-body）は、その会話のホストから読む（web/host-media.mjs）。手元はこれまでどおり innerHTML */
export function mountRenderedMarkdown(node, html, media) { setHostHtml(node, html, media); }

// 描いた HTML から字だけ取る。属性の中の < > は esc 済みなので、タグは < から > までで切れる
const BLOCK_EDGE = /<\/?(?:p|li|pre|br|blockquote|h[1-6]|td|th)\b[^>]*>/gi;
const NAMED_ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const entityChar = (whole, name) => {
  const lower = name.toLowerCase();
  if (!lower.startsWith('#')) return NAMED_ENTITY[lower] ?? whole;
  const code = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : Number(lower.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
};

/**
 * 本文を 1 行の字にする（入力欄の札の 2 行目）。普段の発言と同じ描き方（保存済みの可視化の参照の行は除き、発言へのリンクは名前だけ）で
 * 描いてから字だけ取る（**・` などの記号を出さない）。塊の境目は空白 1 つ
 */
export function markdownPlainLine(source, references) {
  const text = String(source ?? '');
  if (!text.trim()) return '';
  return renderAssistantMarkdown(text, references, 'names')
    .replace(/<span class="code-lang">[^<]*<\/span>/g, '')
    .replace(BLOCK_EDGE, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]+);/gi, entityChar)
    .replace(/\s+/g, ' ')
    .trim();
}

export function withCsp(html) {
  const meta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;
  const s = String(html ?? "");
  if (/<head[^>]*>/i.test(s)) return s.replace(/<head[^>]*>/i, (m) => m + meta);
  if (/<html[^>]*>/i.test(s)) return s.replace(/<html[^>]*>/i, (m) => `${m}<head>${meta}</head>`);
  return meta + s;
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
  return { tag: "code", className: cls ? `tc-code ${cls}` : "tc-code", text: String(s ?? "") };
}

function toolSlot() {
  const slot = el("span", "tc-slot");
  return slot;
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
    if (full) n.attrs = { title: full };
    return n;
  }
  return { tag: "a", className: "tc-main tc-code file-link tc-file", text: shortPath(full, keep), attrs: {
    href: `/local-file?path=${encodeURIComponent(ref.path)}`, "data-file-path": ref.path, title: full,
    ...(ref.line ? { "data-file-line": String(ref.line) } : {}),
  } };
}

/** 地の文の主役。等幅にしないもの（説明・クエリ・タイトルなど） */
function textMain(s, title) {
  return { tag: "span", className: "tc-main tc-text", text: String(s ?? ""), attrs: title ? { title: String(title) } : undefined };
}

/** 主役に添える補足。長くても1行に収める */
function noteSpan(s, title) {
  return { ...textMain(s, title), className: "tc-note" };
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

function drawShell(head, inp, name) {
  const cmd = String(inp.command ?? "");
  const folded = cmd.includes("\n") || cmd.length > 160;
  head.append(codeSpan(folded ? clip(cmd.split("\n")[0], 160) : cmd, "tc-main"));

  const notes = [];
  if (name === "PowerShell") notes.push("PowerShell");
  if (inp.run_in_background) notes.push(t("timeline.tool.background"));
  if (inp.description) notes.push(String(inp.description));
  if (notes.length) head.append(noteSpan(notes.join(" · ")));

}

function drawRead(head, inp) {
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

function drawWrite(head, inp) {
  head.append(pathSpan(inp.file_path));
}

function drawEdit(head, inp) {
  head.append(pathSpan(inp.file_path));
  // Codex の fileChange: 変更したファイルが複数あれば、最初の 1 つに「ほか n ファイル」を添える
  if (Array.isArray(inp.files) && inp.files.length > 1) head.append(noteSpan(t("timeline.tool.moreFiles", { count: inp.files.length - 1, n: fmtN(inp.files.length - 1) })));
  if (inp.replace_all) head.append(noteSpan(t("timeline.tool.replaceAll")));
}

function drawMultiEdit(head, inp) {
  head.append(pathSpan(inp.file_path));
  const edits = Array.isArray(inp.edits) ? inp.edits : [];
  head.append(noteSpan(t("timeline.tool.edits", { count: edits.length, n: fmtN(edits.length) })));
}

function drawGlob(head, inp) {
  head.append(codeSpan(clip(inp.pattern ?? "", 160), "tc-main"));
  if (inp.path) head.append(noteSpan(shortPath(inp.path, 3), inp.path));
}

// i18n-dynamic: timeline.tool.grepMode.
const GREP_MODE = { content: "content", files_with_matches: "files", count: "count" };

function drawGrep(head, inp) {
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

function drawTask(head, inp) {
  head.append(textMain(inp.description || t("timeline.tool.subagent")));
  const bits = [];
  for (const k of ["subagent_type", "name", "model", "isolation"]) {
    if (inp[k]) bits.push(String(inp[k]));
  }
  if (bits.length) head.append(noteSpan(bits.join(" · ")));
}

function drawWebFetch(head, inp) {
  const raw = String(inp.url ?? inp.Url ?? "");
  // safeUrl は相対パスも通すが、リンクにしてよいのは絶対 http(s) だけにする。
  // 壊れた URL を host 自身への相対リンクにしても意味が無く、押せることが誤解を生む
  const u = /^https?:\/\//i.test(raw.trim()) ? safeUrl(raw) : null;
  if (u === null) {
    if (raw.trim()) head.append(codeSpan(clip(raw, 160), "tc-main"));
  } else {
    // md-link: 会話の文中の URL と同じく、押すと既定のブラウザーで開く（web/link-open.mjs）
    head.append({ tag: "a", className: "md-link tc-main tc-link", text: clip(raw, 160),
      attrs: { href: u, target: "_blank", rel: "noopener noreferrer nofollow", title: raw } });
  }
  if (inp.prompt) head.append(noteSpan(clip(inp.prompt, 80), String(inp.prompt)));
}

function drawWebSearch(head, inp) {
  head.append(textMain(clip(inp.query ?? "", 200)));
  const dom = inp.allowed_domains ?? inp.blocked_domains;
  if (Array.isArray(dom) && dom.length) {
    head.append(noteSpan((inp.allowed_domains ? t("timeline.tool.domainsAllowed", { domains: clip(dom.join(", "), 60) }) : t("timeline.tool.domainsBlocked", { domains: clip(dom.join(", "), 60) }))));
  }
}

function drawTodo(head, inp) {
  const todos = Array.isArray(inp.todos) ? inp.todos : [];
  const cur = todos.find((t) => t?.status === "in_progress");
  const done = todos.filter((t) => t?.status === "completed").length;
  head.append(textMain(cur ? String(cur.activeForm || cur.content || "") : t("timeline.tool.todoCount", { count: todos.length, n: fmtN(todos.length) })));
  head.append(noteSpan(t("timeline.tool.todoDone", { done: fmtN(done), total: fmtN(todos.length) })));

}

// このアプリ自身のツール。何をしたかを日本語でそのまま出す（設計メモ 2.2）

function drawPresent(head, inp) {
  const cap = String(inp.caption ?? "").trim();
  head.append(cap ? textMain(cap) : pathSpan(inp.path));
  // i18n-dynamic: timeline.present.kind.
  const kind = ["image", "text", "file", "visualization"].includes(inp.kind)
    ? t(`timeline.present.kind.${inp.kind}`)
    : inp.kind === "html" ? "HTML" : String(inp.kind ?? "");
  const bits = [kind];
  if (cap && inp.path) bits.push(shortPath(inp.path, 2));
  head.append(noteSpan(bits.filter(Boolean).join(" · "), inp.path ? String(inp.path) : null));
}

function drawStatus(head, inp) {
  head.append(textMain(`→ ${String(inp.status ?? "")}`));
  if (inp.reason) head.append(noteSpan(clip(inp.reason, 80), String(inp.reason)));
}

function drawTitle(head, inp) {
  head.append(textMain(`→ ${String(inp.title ?? "")}`));
  if (inp.reason) head.append(noteSpan(clip(inp.reason, 80), String(inp.reason)));
}

function drawFork(head, inp) {
  head.append(textMain(inp.title ? `→ ${String(inp.title)}` : t("timeline.tool.forkHere")));
  if (inp.reason) head.append(noteSpan(clip(inp.reason, 80), String(inp.reason)));
}

/** mcp__<server>__<tool>。サーバ名とツール名を分けて見せる */
function drawMcp(head, inp, name) {
  const parts = String(name).split("__");
  head.append({ tag: "span", className: "tc-server", text: parts[1] ?? "" });
  head.append(textMain(parts.slice(2).join("__") || name));
  const s = summarizeInput(inp);
  if (s) head.append(noteSpan(s));
  // キーと値の格子は「入力」の面の共通部品（renderToolCall が全ツールに入れる）。
  // pleiad_delegate の中身は client.mjs が依頼と内訳で描く（そちらでは格子も出さない）
}

/** pleiad_computer（コンピューターの操作）。主役はエージェントが書いた title、座標などの入力は開いた中に */
function drawComputer(head, inp, name) {
  const given = String(inp.title ?? "").trim();
  const main = textMain(given || computerToolName(name));
  if (!given) main.attrs = { "data-untitled": "1" };
  head.append(main);
}

function drawUnknown(head, inp) {
  const s = summarizeInput(inp);
  if (s) head.append(textMain(s));
}

function drawNativeSubagent(head, inp) {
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
  mcp__pleiad_browser__fill_secret: t("timeline.tool.label.fillSecret"),
  mcp__ply_browser__fill_secret: t("timeline.tool.label.fillSecret"), // legacy-name-ok
};

/** ログイン情報の入力（pleiad_browser の fill_secret）。値は入力にも結果にも無い。何を入れたかと、結果の文（項目の名前とサイト）だけ */
function drawFillSecret(head, inp) {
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
  mcp__pleiad_browser__fill_secret: drawFillSecret,
  mcp__ply_browser__fill_secret: drawFillSecret, // legacy-name-ok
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

// サブエージェントを呼ぶツールの名前。既定の Task・Agent に、バックエンドの申告（describeBackends の subagentTools）を足す
const DELEGATE_TOOL_NAMES = new Set(["Task", "Agent"]);

/**
 * バックエンドの申告（describeBackends の subagentTools）を委譲のツール名に足す。
 * client.mjs がエージェントの一覧ごとに呼ぶ。足すだけ（申告の集まりは増えていくだけなので）
 */
export function applySubagentTools(names) {
  for (const name of names ?? []) if (name) DELEGATE_TOOL_NAMES.add(String(name));
}

/** 委譲のツール（Task / Agent / 申告されたサブエージェントのツール / pleiad_delegate）。右端の状態は client.mjs が子の状態で描くので、結果の要約は出さない */
export const isDelegateToolName = (name) => DELEGATE_TOOL_NAMES.has(String(name ?? "")) || isPleiadDelegateToolName(name);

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

function selectPane(card, which) {
  card.toolSelected = which;
  card.paintToolTabs?.(which);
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
  if (!Number.isFinite(start)) {
    card.paintTiming(undefined, []);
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
  card.paintTiming(toolTimeShort(start), parts);
  // 重ねた矢印（.tc-go）は「値の列」の幅から位置を引く。時刻ボタンが値の列の右に居るので、分だけ --res-w を広げる
  if (card.querySelector(".tc-go")) {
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
 *        lazyInput: input が頭だけのときの { sessionId, id, sig, size?, change? }（web/tool-input-lazy.mjs の lazyInputOf）。
 *          行は頭だけの input で描き、開かれたら全文を取って開いた中身を描き直す。change は行の右端の量をサーバーが全文から数えたもの
 *        deferInput: 閉じたカードの中身（入力の面・差分/コマンドの詳細・端末）を、行を開くまで描かない（履歴の行は主の会話も子の会話のモーダルも。見た目は変わらない）
 * @returns {HTMLElement}
 */
export function renderToolCall(name, input, opts) {
  const draw = () => buildToolCall(name, input, opts);
  return opts.deferred ? draw() : opts.projectTool.mountTool(draw);
}

function buildToolCall(name, input, opts) {
  const raw = String(name ?? "");
  const inp = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const o = opts;
  const projection = o.projectTool;

  const card = el("div", "tc");
  card.projectTool = projection;
  if (isComputerTool(raw)) card.mediaScope = { hostId: o.hostId, sessionId: o.sessionId };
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

  // 1 行目は tc-line に積む（失敗の要点・委譲の行き先は、その下の行として head に足す）
  const line = el("span", "tc-line");
  head.append(line);
  const computer = isComputerTool(raw);
  if (computer) card.classList.add("tc-computer");

  // 描き分け。対象がファイルのツールは、バックエンドごとに違うパスのキーを file_path に揃えて渡す
  // （押すと右パネル、右クリックで操作）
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
  const label = TOOL_LABEL[raw] ?? (computer ? computerVerb(raw) : raw.startsWith("mcp__") ? "MCP" : clip(raw, 24));
  const heading = [];
  draw({ append: (...parts) => heading.push(...parts) }, drawInputOf(inp), raw);
  const title = isPleiadDelegateToolName(raw) && typeof inp?.title === "string" ? inp.title.trim() : "";
  if (title) {
    heading.splice(0, heading.length, { tag: "span", className: "tc-main tc-text", text: title, attrs: { title } });
    card.dataset.retitled = "1";
  }
  const headSlot = toolSlot();
  line.append(headSlot);
  const paintHeading = projection.toolHeading(headSlot, o.deferred && !isDelegateToolName(raw));
  card.toolLabel = label;
  let parts = heading;
  let running = false;
  const refreshHeading = () => {
    card.toolSubject = parts.find(part => part.className.split(" ").includes("tc-main"))?.text;
    paintHeading({ icon: TIC_PATHS[face.icon], label: running ? card.runningVerb : label, parts, running });
  };
  card.updateToolHeading = update => { parts = update(parts); refreshHeading(); };
  card.paintRunningHeading = value => { running = value; refreshHeading(); };
  refreshHeading();

  // 閉じたカードがたくさん並ぶ筋（o.deferInput）では、中身の面とタブの器も開くまで DOM に置かない。
  // タブの器にはカードごとの React root（projection.toolTabs）が付くため、閉じたまま作ると開く前から重い。
  let paneMain = null, paneInput = null, inputSlot = null, detailSlot = null;
  let bodyShellBuilt = false;
  card.toolRawOutput = el("div");
  card.toolRawOutput.className = "tc-contents";
  const buildBodyShell = () => {
    if (bodyShellBuilt) return;
    bodyShellBuilt = true;
    card.toolBodyPending = false;
    paneMain = el("div", "tc-pane tc-pane-main on");
    paneInput = face.tab ? el("div", "tc-pane tc-pane-input") : paneMain;
    if (face.tab) {
      const slot = el("div");
      slot.className = "tc-contents";
      slot.append(paneMain, paneInput);
      body.append(slot);
      card.paintToolTabs = projection.toolTabs(slot, {
        main: paneMain, input: paneInput, label: t(`timeline.tool.tab.${face.tab}`),
        icon: TIC_PATHS[face.icon], inputIcon: TIC_PATHS.arrow,
        choose(which) { card.toolPaneChosen = true; selectPane(card, which); },
      }, o.deferred);
    } else body.append(paneMain);
    inputSlot = toolSlot();
    paneInput.append(inputSlot);
    detailSlot = toolSlot();
    const detailPane = draw === drawShell || draw === drawTask ? paneInput : paneMain;
    detailPane.append(detailSlot);
    if (draw === drawShell) {
      const terminal = terminalView();
      terminal.classList.add("tc-res-view");
      paneMain.append(terminal);
      drawTerminal = (props) => (paintTerminalNow ??= projection.terminal(terminal, o.deferred))(props);
    }
    selectPane(card, card.toolSelected ?? "main");
  };
  // 閉じたカードがたくさん並ぶ筋（o.deferInput。履歴の行は主の会話・子の会話のモーダルとも）は、カードの中身（入力の面・差分/コマンドの詳細・端末）を開いたときに描く。
  // 入力の JSON とコマンドの色分け（codeBlock）は、150 件のツール行では開く時間の 3 割ほどを占める。閉じた中身は見えないので、
  // 閉じている間に渡されたものは最後の 1 つだけ覚え、開いたらその内容で 1 度だけ描く（見た目・中身は今までと同じ）
  let paintInputNow = null, paintDetailNow = null, paintTerminalNow = null;
  let heldInput, heldDetail, heldTerminal;
  let bodyDrawn = !(o.deferInput && !o.open);
  card.toolBodyPending = !bodyDrawn;
  let drawTerminal = () => {};
  const drawInput = (value) => {
    if (!bodyDrawn) { heldInput = value; return; }
    (paintInputNow ??= projection.toolInput(inputSlot, card.toolRawOutput,
      isDelegateToolName(raw), Boolean(face.tab), o.deferred))(value);
  };
  const drawDetail = (detail) => {
    if (!bodyDrawn) { heldDetail = detail; return; }
    (paintDetailNow ??= projection.toolDetails(detailSlot, o.deferred))(detail);
  };
  const revealBody = () => {
    if (bodyDrawn) return;
    buildBodyShell();
    bodyDrawn = true;
    let drew = false;
    if (heldDetail !== undefined) { const value = heldDetail; heldDetail = undefined; drawDetail(value); drew = true; }
    if (heldInput !== undefined) { const value = heldInput; heldInput = undefined; drawInput(value); drew = true; }
    if (heldTerminal !== undefined) { const value = heldTerminal; heldTerminal = undefined; drawTerminal(value); drew = true; }
    // 結果は閉じている間は見出し（状態・時刻）だけに反映し、開いた中身（出力・ファイル一覧・画像）はここで描く
    if (card.toolResult !== undefined) { applyToolResult(card, card.toolResult, o.deferred); drew = true; }
    // 取り置いた描きは pending に積まれる（deferred）。開いた時点で流す（次の描き直しまで待たない）
    if (drew) projection.commit?.();
  };
  if (!bodyDrawn) {
    details.addEventListener("toggle", () => { if (details.open) revealBody(); });
    // 会話内検索が、まだ開いていないカードの中の結果を印すとき（conversation-toc）。開かずに中身だけ描く
    card.paintDeferredBody = revealBody;
  }
  if (draw === drawShell) {
    card.paintTerminal = (props) => {
      if (!bodyDrawn) { heldTerminal = props; return; }
      drawTerminal(props);
    };
    card.shellPrompt = raw === "PowerShell" ? "PS> " : "$ ";
  }
  if (!card.toolBodyPending) buildBodyShell();
  const fillBody = source => {
    const input = drawInputOf(source);
    card.toolInput = input;
    const detail = toolInputDetail(draw, input);
    drawDetail(detail);
    drawInput(computer ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== "title")) : input);
    card.toolChange = toolChange(raw, input);
    card.toolHasInputContent = detail?.kind === "diff" || detail?.kind === "todos";
    if (card.paintTerminal) {
      card.shellCommand = String(input.command ?? "");
      if (card.toolResult === undefined) card.paintTerminal({ command: card.shellCommand, prompt: card.shellPrompt, running: true });
    }
  };
  fillBody(inp);
  selectPane(card, card.toolHasInputContent ? "main" : "input");

  // 入力の大きい中身が印のとき: 行の右端の量（−N +M）はサーバーが全文から数えて印に添えている。閉じた見た目は頭だけの入力で足りる
  const lazy = isLazyInput(o.lazyInput) ? o.lazyInput : null;
  if (lazy) {
    if ("change" in lazy) card.toolChange = lazy.change ?? null;
    card.toolInputLazy = true;
    let state = "idle";
    const note = el("div", "tc-lazy-note");
    body.prepend(note);
    const paintNote = projection.toolLoad(note, o.deferred);
    const fillLazy = () => {
      if (state !== "idle") return;
      state = "loading";
      card.classList.add("tc-lazy-loading");
      paintNote({ failed: false, retry: fillLazy });
      fetchToolInput(lazy).then(full => {
        if (!projection.isActive()) return;
        card.classList.remove("tc-lazy-loading");
        fillBody(full);
        if (card.toolResult !== undefined) applyToolResult(card, card.toolResult);
        card.toolInputLazy = false;
        state = "done";
        paintNote(null);
      }, () => {
        if (!projection.isActive()) return;
        card.classList.remove("tc-lazy-loading");
        state = "idle";
        paintNote({ failed: true, retry: fillLazy });
      });
    };
    details.addEventListener("toggle", () => { if (details.open) fillLazy(); });
    if (o.open) fillLazy();
  }

  // 右端: 結果（走っている間は弧と経過秒。web/tool-bundle.mjs）。時刻のボタン。開閉の印
  const status = el("span", "tc-res");
  line.append(status);
  let statusSlot = toolSlot();
  status.append(statusSlot);
  let paintStatus = projection.toolStatus(statusSlot, o.deferred);
  card.paintStatus = (props = {}) => {
    if (!status.contains(statusSlot)) {
      statusSlot = toolSlot();
      status.replaceChildren(statusSlot);
      paintStatus = projection.toolStatus(statusSlot, false);
    }
    card.toolHasScreenshot = Boolean(props.shot);
    delete status.dataset.sig;
    status.classList.toggle("tc-res-err", Boolean(props.error && !props.delegate));
    status.classList.toggle("tc-res-wait", Boolean(props.waiting));
    paintStatus(props);
  };
  if (raw === "invoke_subagent" && !o.history) card.paintStatus({ text: t("timeline.result.subagentRunning") });
  const timing = toolSlot();
  line.append(timing);
  card.paintTiming = projection.toolTiming(timing, o.deferred);
  updateWhen(card);
  line.append(chevron());
  return card;
}

// -------------------------------------------------------------- ツールの結果

/** 結果の形は SDK の生ブロックだったり history.mjs の {text} だったりする。文字列に均す */
export function resultText(r) {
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

/** 検索・探すの結果: 全部がファイルのパスなら、ファイルリンクの一覧。そうでなければ null */
function fileList(text, project, deferred) {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^(Found \d+|No (matches|files) found|\(?[Tt]runcated)/.test(l));
  if (!lines.length || lines.some((l) => !looksLikePath(l))) return null;
  const list = el("ul", "tc-res-view tc-files");
  project(list, lines.map(full => {
    const ref = !/[<>"|*?]/.test(full) ? fileReference(full) : null;
    return { full, short: shortPath(full, 4), path: ref?.path, line: ref?.line };
  }), deferred);
  return list;
}

/**
 * pleiad_computer の行の仕上げ: 題（入力に無ければ橋が補ったもの）・対象のアプリ（と確認なしの自動許可）・撮った画面のサムネイル・
 * まとめて実行した動作の内訳。撮った画面は結果の images（/computer-shot/…）から読み、行の右端に置く
 */
function decorateComputerRow(node, info, result, deferred) {
  const bits = [];
  if (info.app) bits.push(info.app);
  // 確認なし・すべて許可のときの、そのアプリのターンで最初の呼び出し（「許可 · 確認なしのため自動」）
  // i18n-dynamic: timeline.computer.grant.
  if (info.grant) bits.push(t(`timeline.computer.grant.${info.grant}`));
  node.updateToolHeading(parts => {
      const updated = parts.filter(part => part.attrs?.["data-computer-result"] !== "1").map(part =>
        part.attrs?.["data-untitled"] === "1" && info.title ? { ...part, text: info.title } : part);
      if (bits.length) {
        const text = bits.join(" · ");
        updated.push({ tag: "span", className: "tc-note", text, attrs: { title: text, "data-computer-result": "1" } });
      }
      return updated;
    });
  const shot = info.state === "stopped" ? null : shotsOf(result)[0];
  const preview = shot && { ...shot, ...node.mediaScope,
    title: node.toolSubject ?? "", app: info.app ?? "",
  };
  if (info.actions.length && !node.toolBodyPending) {
    const actions = info.actions.map(a => {
      const state = a.state === "failed" ? t("timeline.result.failed") : a.state === "stopped" ? reasonShort(a.reason) : "";
      return { label: computerVerb(COMPUTER_PREFIX + String(a.tool ?? "")), detail: [a.app, state].filter(Boolean).join(" · ") };
    });
    const pane = node.querySelector(".tc-pane-main") ?? node.querySelector(".tc-details-body") ?? node;
    const target = el("div", "tc-computer-result");
    target.classList.add("tc-contents");
    pane.prepend(target);
    node.projectTool.toolResultDetails(target, { actions }, deferred);
  }
  return preview;
}

function showToolReason(node, head, reason, deferred) {
  const target = toolSlot();
  target.classList.add("tc-result-reason");
  head.append(target);
  node.projectTool.toolResultDetails(target, { reason }, deferred);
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
  const previousResult = new Set(node.querySelectorAll(".tc-out, .tc-preview, .tc-res-view:not(.tc-term), .tc-result-reason, .tc-computer-result"));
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
    if (shell) show(shell);
  }
  node.classList.remove("tc-error", "tc-done", "tc-running", "tc-waiting", "tc-stopped", "tc-unverified");
  if (node.dataset) node.dataset.stopReason = "";
  if (result == null) { node.paintStatus(); return node; }

  const head = node.querySelector(".tc-head") ?? node;
  const tool = node.dataset?.tool ?? "";
  const body = resultText(result);
  node.toolResultText = body;
  // 人が承認を拒否したツールは失敗ではない（✕ にせず、見出しの「✕ n」にも数えない。web/client.mjs の rowApprovalCard が印を付ける）
  const denied = node.dataset?.denied === "1";
  // コンピューターの操作は、止めた・断った・待っているを失敗に数えない（印の行の state）
  const computer = isComputerTool(tool) ? computerInfo(result) : null;
  const isError = (computer ? computer.state === "failed" : Boolean(result?.isError ?? result?.is_error)) && !denied;
  const cut = Boolean(result?.truncated);
  const delegate = isDelegateToolName(tool);
  const draw = TOOL_DRAW[tool];

  node.classList.add(isError ? "tc-error" : "tc-done");
  if (computer?.state === "stopped") { node.classList.add("tc-stopped"); node.dataset.stopReason = computer.reason ?? ""; }
  const status = {};
  {
    if (isError) {
      // 失敗は記号と太字で。色は付けない（差し色は「あなたを待っている」だけ）
      const code = computer ? null : exitCodeOf(body);
      status.error = true;
      status.text = code != null && code !== 0 ? t("timeline.result.failedExit", { code }) : t("timeline.result.failed");
      const why = failureLine(body);
      if (why && !delegate) showToolReason(node, head, { text: why }, deferred);
    } else if (denied) {
      status.text = t("chat.approval.denied");
    } else if (tool === "invoke_subagent") {
      status.text = t("timeline.result.subagentCompleted");
    } else if (computer) {
      // 止めた（Esc・止める・ロック・禁止・拒否）は ✕ にせず、止めた印と短い理由。理由の 1 文は行の下に
      if (computer.state === "stopped") {
        status.kind = "stopped";
        status.text = reasonShort(computer.reason);
        const why = reasonLong(computer.reason, computer.app) ?? failureLine(body);
        if (why) showToolReason(node, head, { text: why, stopped: true }, deferred);
      } else if (computer.state === "waiting") status.text = t("timeline.computer.waiting");
      else if (computer.unverified) {
        // wait_until の問いを確かめられなかった（docs/specs/desktop.md）。弱い印「未確認」と理由の 1 文・設定へのリンク。失敗にも止めたにも数えない
        const why = unverifiedText(computer.unverified, resetDateText(computer.unverified.resetAt));
        status.kind = "unverified";
        showToolReason(node, head, { text: why, unverified: true }, deferred);
        node.classList.add("tc-unverified");
      }
    }
    // 成功した行の右端は空のまま。結果の要約（「N 行」「N 件」）は行に出さない——開いた中身が語る（v4）
  }

  if (computer) {
    status.shot = decorateComputerRow(node, computer, result, deferred);
    status.openShot = openShotFrom;
  }
  node.paintStatus(status);

  // 時刻の詳細: 終わりの時刻（サーバーが結果に付けた at、履歴は正規化の endAt）と終了コードを覚えて書き直す
  node.toolEnded = localTime(result?.at ?? result?.endAt) ?? node.toolEnded;
  // 終了コードは実行系ツールの非 0 だけ（他のツールの出力に "exit 1" が含まれていても関係ない）
  const shellCode = draw === drawShell ? exitCodeOf(body) : null;
  node.toolExitCode = shellCode !== null && shellCode !== 0 ? shellCode : null;
  updateWhen(node);

  // 閉じたカードの中身をまだ作っていないときは、出力の DOM はここでは作らない。
  // 見出し（状態・時刻・失敗の理由）だけを更新し、開いたときの paintDeferredBody が同じ結果でもう一度ここへ来て中身を描く。
  // 画像の行（.tc-preview）は details の外（カード直下）に置くので、閉じていても今まで通り見せる。
  const paintImages = () => {
    for (const img of computer ? [] : result?.images ?? []) {
      const src = presentImg(img.url ?? img.dataUri ?? "");
      if (!src) continue;
      const preview = el("div", "tc-preview");
      const file = img.path ? fileReference(String(img.path)) : src.startsWith("/local-file?") ? fileReference(src) : null;
      node.append(preview);
      node.projectTool.toolImage(preview, { src, caption: img.caption, path: file?.path }, deferred);
    }
  };
  if (node.toolBodyPending) {
    const hasResult = Boolean(body.trim() || result?.images?.length);
    const plan = tool === "ExitPlanMode" && !isError;
    if (!node.toolPaneChosen) selectPane(node, !plan && (hasResult || node.toolHasInputContent) ? "main" : "input");
    paintImages();
    return node;
  }

  // 開いた中。出力の見せ方はツール別（実行 = 端末面、検索・探す = ファイル一覧）。主タブの面へ。
  // 生の出力は「入力」の面の折りたたみの奥（pleiad_delegate の振り分けの JSON・実行の生テキスト）
  const detailsBody = node.querySelector(".tc-details-body");
  const mainPane = node.querySelector(".tc-pane-main") ?? detailsBody;
  const exitCode = exitCodeOf(body);
  const terminal = node.querySelector(".tc-term");
  if (terminal) node.paintTerminal({ command: node.shellCommand, prompt: node.shellPrompt, output: clip(body, 20000), exitCode });
  const view = terminal ?? (body.trim() && (draw === drawGlob || draw === drawGrep)
    ? fileList(body, node.projectTool.toolFiles, deferred) : null);
  if (view && mainPane && view.parentNode !== mainPane) mainPane.append(view);

  const output = el("div", "tc-out");
  node.projectTool.toolResult(output, body, cut, deferred);
  // 処理済みの見せ方があるツール（端末面・ファイル一覧）と pleiad_delegate（内訳の描きは client.mjs）は、
  // 生の出力を「入力」の面の折りたたみの奥へ。それ以外は主タブの面にそのまま（読む = 内容、委譲 = 結果のレポート）
  const raw = node.toolRawOutput;
  const intoFold = Boolean(view) || (isPleiadDelegateToolName(tool) && (!isError || Boolean(parseRoutingFailure(body))));
  if (raw && intoFold) raw.append(output);
  else if (mainPane) mainPane.append(output);
  else (detailsBody ?? node).append(output);
  // Only unopened cards follow arriving results; a person keeps the pane they opened.
  const hasResult = Boolean(body.trim() || result?.images?.length);
  const plan = tool === "ExitPlanMode" && !isError;
  if (!node.toolPaneChosen) selectPane(node, !plan && (hasResult || node.toolHasInputContent) ? "main" : "input");
  if (isError && mainPane && !intoFold) mainPane.prepend(output);
  paintImages();
  return node;
}

/** Render child metadata on the same card as saved or live tool input/output. */
export function showDelegateCard(card, result, { taskId, ...data } = {}) {
  // 委譲の内訳を出すカードは少数なので、従来どおり中身まで作る（開く矢印・振り分けの表示を遅らせない）
  card.paintDeferredBody?.();
  const id = isPleiadDelegateToolName(card.dataset.tool) ? delegateTaskId(result) : taskId;
  if (!card.paintDelegate) {
    if (!id) return null;
    const details = toolSlot(), action = toolSlot();
    action.classList.add("tc-delegate-action");
    card.querySelector(".tc-pane-main").prepend(details);
    card.append(action);
    card.paintDelegate = card.projectTool.delegate(details, action);
  }
  if (!id) {
    delete card.dataset.taskId;
    card.classList.remove("tc-delegate");
    card.paintDelegate(null);
    return null;
  }
  card.dataset.taskId = id;
  card.classList.add("tc-delegate");
  const request = card.toolInput?.task;
  const route = data.routing ?? delegateResult(result)?.routing;
  const model = route ? (isAutoRouting(route) ? routingFacts(route, data) : pinnedFacts(route, data)) : {};
  const target = data.target ?? (route?.target && {
    automatic: route.mode === "auto", label: routingLine(route, data.names),
  });
  const outcome = data.outcome;
  if (outcome || data.open) {
    card.paintStatus({
      delegate: { unmerged: Boolean(outcome?.unmerged), when: outcome?.when, canOpen: Boolean(data.open) },
      waiting: outcome?.state === "waiting",
      error: outcome?.state === "failed",
      runningSince: outcome?.state === "running" ? outcome.startedAt : undefined,
      elapsed: milliseconds => clock(milliseconds / 1000),
      text: outcome?.text,
    });
  }
  if (outcome?.state) card.dataset.dstate = outcome.state;
  else delete card.dataset.dstate;
  card.querySelector(".tc-head").setAttribute("aria-label", t("timeline.delegate.label", {
    title: card.toolSubject ?? "", agent: target?.label ?? "", state: outcome?.label ?? outcome?.text ?? "",
  }));
  card.paintDelegate({
    ...model, ...data, taskId: id, target,
    request: data.request ?? (typeof request === "string" && request.trim() || undefined),
  });
  return id;
}
