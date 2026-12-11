// 発言の操作（web/message-actions.mjs）・長い発言の畳み（web/fold.mjs）・送った直後の画像の枠（web/attachment-frame.mjs）。
import { messageMenuPlan, setupMessageMenu, COPIED_MS, aiReportUrl, CHILD_MENU } from "../../web/message-actions.mjs";
import { frameSize, pendingImageHtml, SLOW_MS } from "../../web/attachment-frame.mjs";
import { revealFold } from "../../web/fold.mjs";
import { postMenu, postFixes } from "../../web/channels/post-menu.mjs";
import { viewSides } from "../../web/channels/channel-people.mjs";
import { copyIcon, replyIcon, reactIcon, REPLY_PATH, REACT_PATHS, editIcon, editTextIcon } from "../../web/icons.mjs";
import { PRESS_HINT, PRESS_HINT_END } from "../../web/long-press.mjs";

export const name = "message-actions";
export const title = "発言のメニュー: 並び・右クリックの譲り方・キーボード・長押しの手応え / 畳みを開く / 送った直後の画像の枠";

const keys = (plan) => plan.map((p) => p.key).join(",");

// 押した先の入れ物を最小限で真似る。closest(sel) は sel のどれかに当たる自分か祖先を返す
const node = (tag, classes = [], parent = null) => {
  const n = { tag, classes: new Set(classes), parent };
  n.closest = (sel) => {
    const wanted = sel.split(",").map((s) => s.trim());
    for (let x = n; x; x = x.parent) {
      if (wanted.some((w) => (w.startsWith(".") ? x.classes.has(w.slice(1)) : w.startsWith("[") ? x.attrs?.has(w.slice(1, -1)) : x.tag === w))) return x;
    }
    return null;
  };
  return n;
};

export default async function (t) {
  // ---- メニューの並びと文言
  t.ok("自分の発言: コピー・ここから分岐 / 編集して再送信・再送信・原文",
    keys(messageMenuPlan({ kind: "user", source: true })) === "copy,fork,sep,edit,resend,source");
  t.ok("保存前の自分の発言: 編集・再送信は出さない",
    keys(messageMenuPlan({ kind: "user", source: true, editable: false })) === "copy,fork,sep,source");
  t.ok("エージェントの返答: 返答をコピー・ここから分岐・報告", keys(messageMenuPlan({ kind: "ai" })) === "copy,fork,sep,report"
    && messageMenuPlan({ kind: "ai" })[0].label === "返答をコピー");
  t.ok("報告は Pleiad 開発者への Issue を開き、会話本文を自動で含めない", (() => {
    const url = new URL(aiReportUrl());
    return url.origin === 'https://github.com' && url.pathname === '/OzEngineJP/pleiad/issues/new'
      && url.searchParams.get('title') === 'Pleiad で表示された不適切な AI の内容'
      && url.searchParams.get('body')?.includes('会話本文を自動で添付しません');
  })());
  t.ok("続きの発言を右クリックしたときの分岐は「この発言から分岐」", messageMenuPlan({ kind: "ai", part: true }).find((p) => p.key === "fork").label === "この発言から分岐"
    && messageMenuPlan({ kind: "ai" }).find((p) => p.key === "fork").label === "ここから分岐");
  t.ok("分岐できない返答にも報告は出す", keys(messageMenuPlan({ kind: "ai", canFork: false })) === "copy,sep,report");
  t.ok("`!` の行は「入力欄に写す」を足し、編集・再送信は出さない", keys(messageMenuPlan({ kind: "cmd", shell: true })) === "copy,toComposer,fork");
  // ---- 作業のダイアログの子の会話: 分岐・編集して再送信・再送信を出さず、残りは本体と同じ項目
  const child = (kind) => messageMenuPlan({ kind, source: kind === "user", ...CHILD_MENU });
  t.ok("子の会話の自分の発言: コピー・原文だけ（分岐・編集して再送信・再送信なし）", keys(child("user")) === "copy,sep,source"
    && child("user").map((p) => p.label).join("|").includes("エージェントに渡した原文を見る"));
  t.ok("子の会話のエージェントの返答: 返答をコピー・報告だけ（分岐なし）", keys(child("ai")) === "copy,sep,report"
    && child("ai")[0].label === "返答をコピー");
  t.ok("子の会話の絞り込みは本体の項目の部分集合（本体の並びは変えない）", (() => {
    const mainUser = keys(messageMenuPlan({ kind: "user", source: true }));
    return mainUser === "copy,fork,sep,edit,resend,source" && Object.isFrozen(CHILD_MENU)
      && !("fork" in Object.fromEntries(child("user").map((p) => [p.key, 1]))) && !child("ai").some((p) => p.key === "fork");
  })());
  const menu = (kind) => postMenu({ post: { author: { kind }, text: 'private content' }, t: () => 'react', name: 'bot', time: '', react: () => {} }).items;
  t.ok("Channels の bot 投稿にも報告を出し、人やシステムの投稿には出さない", menu('bot').some(item => item.label === '不適切な AI の内容を報告')
    && !menu('human').some(item => item.label === '不適切な AI の内容を報告')
    && !menu('system').some(item => item.label === '不適切な AI の内容を報告'));
  // 右クリックのメニューの項目は、左の絵を持つ（絵だけ欠けると、文字の左が空いたまま出る）
  const rows = (items) => items.filter(item => !item.sep && !item.tools);
  const tools = (items) => items.find(item => item.tools)?.tools ?? [];
  const drawn = (items) => rows(items).every(item => typeof item.icon === 'string' && item.icon.startsWith('<svg') && !/<(circle|rect|line|polyline)/.test(item.icon));
  const everyPlan = [{ kind: 'user', source: true }, { kind: 'ai' }, { kind: 'cmd', shell: true }];
  t.ok("発言のメニューの並びの全項目に絵がある", everyPlan.every(args => messageMenuPlan(args).filter(p => !p.sep).every(p => typeof p.icon === 'string' && p.icon.includes('<path'))));
  const withActions = (kind, more = {}) => postMenu({ post: { author: { kind }, text: 'private content' }, t: (key) => key, name: 'me', time: '', react: () => {},
    pick: () => {}, reply: () => {}, source: () => {}, fork: () => {}, edit: () => {}, resend: () => {}, ...more }).items;
  t.ok("Channels の投稿のメニュー（返信・リンクをコピー・コピー・分岐・編集・再送信・原文・報告）の全行に絵がある（Menu が描ける path だけ）",
    ['human', 'bot'].every(kind => rows(withActions(kind)).length >= 4 && drawn(withActions(kind))));
  t.ok("頭は絵文字の列（よく使う 5 つ ＋ ほかの絵文字）、続いて返信・リンクをコピー", (() => {
    const items = withActions('human');
    const row = tools(items);
    return Boolean(items[0].tools) && row.length === 6 && row.at(-1).icon === reactIcon
      && rows(items)[0].label === 'channels:feed.reply' && rows(items)[1].label === 'リンクをコピー';
  })());
  t.ok("返信・リアクションの絵は投稿の道具と同じ形", (() => {
    const items = withActions('human');
    const reply = rows(items)[0].icon, react = tools(items).at(-1).icon;
    return reply === replyIcon && reply.includes(REPLY_PATH) && REACT_PATHS.every(d => react.includes(d));
  })());
  t.ok("絵文字を付ける先が無い所は、絵文字の列を置かない（無効の列も置かない）",
    !withActions('human', { pick: null }).some(item => item.tools) && tools(withActions('human')).every(item => !item.disabled));
  t.ok("リンクにできない投稿（場所が分からない）は、リンクをコピーを隠さずに無効にする",
    rows(withActions('human'))[1].disabled === true && rows(postMenu({ post: { id: 'p', channelId: 'c', author: { kind: 'human' } }, t: (key) => key, name: '', time: '', react: () => {}, reply: () => {} }).items)[1].disabled !== true);
  // ---- 編集（その場で直す）・削除（承認済み 2026-12-11。モック message-edit-delete）
  t.ok("自分の投稿: 返信・リンク・コピー・分岐 ／ 編集・編集して再送信・再送信・原文 ／ 削除（最後）",
    keys(messageMenuPlan({ kind: 'user', source: true, link: true, reply: 'r', inline: true, remove: true })) === "reply,linkCopy,copy,fork,sep,editPost,edit,resend,source,sep,delete");
  t.ok("流れの自分の投稿（送り直しなし）: 編集の後に区切り、削除",
    keys(messageMenuPlan({ kind: 'user', canFork: false, editable: false, inline: true, remove: true })) === "copy,sep,editPost,sep,delete");
  t.ok("bot の投稿: 報告と削除は同じ組（間に区切りを置かない）。編集は置かない",
    keys(messageMenuPlan({ kind: 'ai', canFork: false, inline: true, remove: true })) === "copy,sep,report,delete");
  t.ok("削除は赤（danger）で、ショートカットを持たない。チャットの既定には出さない", (() => {
    const del = messageMenuPlan({ kind: 'user', remove: true }).find((p) => p.key === 'delete');
    return del?.danger === true && !('shortcut' in del) && !messageMenuPlan({ kind: 'user' }).some((p) => p.key === 'delete' || p.key === 'editPost');
  })());
  t.ok("「編集」と「編集して再送信」は違う絵（文の行と鉛筆）", (() => {
    const plan = messageMenuPlan({ kind: 'user', inline: true });
    const inline = plan.find((p) => p.key === 'editPost'), resend = plan.find((p) => p.key === 'edit');
    return inline.icon === editTextIcon && resend.icon === editIcon && editTextIcon !== editIcon;
  })());
  const fixedMenu = (kind) => postMenu({ post: { id: 'p', channelId: 'c', author: { kind }, text: 'x' }, t: (key) => key, name: 'me', time: '', react: () => {},
    reply: () => {}, editPost: () => {}, remove: () => {} }).items;
  t.ok("Channels の投稿のメニュー: 編集・削除の行にも絵があり、削除は赤", ['human', 'bot'].every((kind) => drawn(fixedMenu(kind)))
    && rows(fixedMenu('human')).at(-1).danger === true && rows(fixedMenu('bot')).at(-1).danger === true);
  // 行の字は共通の t（言語の束）で引くので、行は絵で見分ける
  t.ok("bot の投稿には、編集を渡されても置かない（直せない）",
    !rows(fixedMenu('bot')).some((row) => row.icon === editTextIcon) && rows(fixedMenu('human')).some((row) => row.icon === editTextIcon));
  t.ok("編集・削除の行は渡した口を呼ぶ", (() => {
    const called = [];
    const items = postMenu({ post: { id: 'p', author: { kind: 'human' } }, t: (key) => key, name: '', time: '', react: () => {},
      editPost: () => called.push('edit'), remove: () => called.push('delete') }).items;
    for (const row of rows(items)) if (row.icon === editTextIcon || row.danger) row.onClick();
    return called.join() === 'edit,delete';
  })());
  const me = { author: { kind: 'human' } }, bot = { author: { kind: 'bot', botId: 'b' } };
  const fixes = (post, channel = {}, readOnly = false, selfUid = null) => JSON.stringify(postFixes({ post, channel, readOnly, selfUid }));
  const both = '{"edit":true,"remove":true}', none = '{"edit":false,"remove":false}';
  t.ok("直す・消すを置くか: 自分は両方、bot は削除だけ、システムは無し",
    fixes(me) === both && fixes(bot) === '{"edit":false,"remove":true}' && fixes({ author: { kind: 'system' } }) === none);
  t.ok("組織のチャンネル: 書いた本人の投稿（uid が自分・uid の無いオーナーの投稿）には両方を置く",
    fixes(me, { workspaceId: 'w' }) === both && fixes({ author: { kind: 'human', uid: 'u1' } }, { workspaceId: 'w' }, false, 'u1') === both);
  t.ok("組織のチャンネル: ほかの人の投稿・bot の投稿には置かない（自分の uid が分からなくても置かない）",
    [fixes({ author: { kind: 'human', uid: 'u2' } }, { workspaceId: 'w' }, false, 'u1'), fixes({ author: { kind: 'human', uid: 'u2' } }, { workspaceId: 'w' }),
      fixes(bot, { workspaceId: 'w' }, false, 'u1')].every((got) => got === none));
  {
    // uid の無い投稿はホストのオーナー（ownerUid）のもの: オーナーの画面は置き、メンバーの画面は置かない
    const sides = viewSides;
    const people = (viewerUid) => ({ enabled: true, people: [], candidates: [], canRemove: false, ownerUid: 'u1', viewerUid });
    const fixOn = (post, s) => JSON.stringify(postFixes({ post, channel: { workspaceId: 'w' }, ...s }));
    t.ok("組織のチャンネル: uid の無い投稿は、オーナーの画面だけ両方を置き、メンバーの画面には置かない",
      fixOn(me, sides(people('u1'), 'u1')) === both && fixOn(me, sides(people('u2'), 'u2')) === none
        && fixOn({ author: { kind: 'human', uid: 'u2' } }, sides(people('u2'), 'u2')) === both
        && fixOn(me, sides({ enabled: false }, 'u1')) === both);
  }
  t.ok("アーカイブ済み・読み取り専用・消えた投稿には置かない",
    [fixes(me, { archivedAt: 1 }), fixes(me, { workspaceId: 'w', archivedAt: 1 }, false, null), fixes(me, {}, true), fixes({ ...me, deletedAt: 1 }), JSON.stringify(postFixes({ post: null }))]
      .every((got) => got === none));
  t.ok("コピーの絵は共通のコピーの絵", messageMenuPlan({ kind: 'user' })[0].icon === copyIcon);
  t.ok("コピーの印は 1.2 秒", COPIED_MS === 1200);

  // ---- 右クリック・キーボード
  const listeners = {};
  // 同じ種類の受け口が複数（長押しの手応えの後始末も contextmenu を聞く）あるので、つないで全部呼ぶ
  const root = { addEventListener: (type, fn) => { const prev = listeners[type]; listeners[type] = prev ? (e) => { prev(e); fn(e); } : fn; } };
  const m = node("div", ["m"], null);
  const body = node("div", ["body"], m);
  const link = node("a", [], body);
const refBody = node("div", ["ref-body"], body);
const refText = node("span", [], refBody);
  const code = node("pre", [], body);
  const more = node("button", ["who-btn"], node("div", ["who"], m));
  const opened = [];
  setupMessageMenu(root, { resolve: (target) => (target.closest(".m") ? { m, part: false } : null), open: (hit, at) => opened.push(at) });
  globalThis.getSelection = () => ({ toString: () => "" });
  try {
    let prevented = 0;
    const context = (target, extra = {}) => listeners.contextmenu({ target, defaultPrevented: false, isTrusted: true, clientX: 30, clientY: 40, preventDefault: () => { prevented++; }, ...extra });
    context(body);
    t.ok("本文の上の右クリックは発言のメニュー（押した位置に出す）", opened.length === 1 && opened[0].x === 30 && opened[0].y === 40 && !opened[0].key && prevented === 1);
    context(link); context(code);
    t.ok("リンクとコードの上は今のメニュー（ブラウザーなど）に譲る", opened.length === 1 && prevented === 1);
    globalThis.getSelection = () => ({ toString: () => "選んだ字" });
    context(body);
    t.ok("字を選んでいるときは譲る", opened.length === 1);
    context(body, { isTrusted: false });
    t.ok("長押し（合成のイベント）は、OS が語を選んでいても開く", opened.length === 2);
    globalThis.getSelection = () => ({ toString: () => "" });
    context(body, { defaultPrevented: true });
    t.ok("ほかが処理したイベントは触らない", opened.length === 2);
    context(refText);
    t.ok("引用カードの本文（.ref-body）の上はブラウザーのメニューに譲る（長押しは字の選択）", opened.length === 2);
    context(refText, { isTrusted: false });
    t.ok("引用カードの本文の上の長押し（合成のイベント）も開かない", opened.length === 2);
    context(more, { clientX: 0, clientY: 0 });
    t.ok("⋯ の上の（座標の無い）メニューキー由来のイベントはキーボードの開き方（⋯ の位置に出す）", opened.length === 3 && opened[2].key === true);
    let keyPrevented = 0;
    const press = (target, key, extra = {}) => listeners.keydown({ target, key, shiftKey: false, defaultPrevented: false, isComposing: false, preventDefault: () => { keyPrevented++; }, ...extra });
    press(more, "F10", { shiftKey: true });
    press(more, "ContextMenu");
    t.ok("Shift+F10 とメニューキーで開く", opened.length === 5 && opened.slice(3).every((a) => a.key) && keyPrevented === 2);
    press(more, "F10");
    press(link, "ContextMenu");
    t.ok("Shift の無い F10・リンクの上のメニューキーは開かない", opened.length === 5);

    // ---- 長押しの手応え（.pressing）は web/long-press.mjs の合図でだけ付く（指を置いただけ・スクロールの指では付かない）
    const cls = new Set();
    m.classList = { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) };
    t.ok("手応え: 指を置いただけ（pointerdown）では縮めない", !listeners.pointerdown && !listeners.pointermove);
    listeners[PRESS_HINT]({ target: body });
    t.ok("手応え: 長押しの合図が来たら発言を縮める", cls.has("pressing"));
    listeners[PRESS_HINT_END]({ target: body });
    t.ok("手応え: 合図の終わり（離した・動かした・スクロールした）で外す", !cls.has("pressing"));
    listeners[PRESS_HINT]({ target: link });
    t.ok("手応え: リンクの上は縮めない（ブラウザーのメニューに譲る）", !cls.has("pressing"));
    listeners[PRESS_HINT]({ target: body });
    listeners.contextmenu({ target: body, defaultPrevented: false, isTrusted: false, clientX: 1, clientY: 1, preventDefault() {} });
    t.ok("手応え: メニューを開いたら（contextmenu）外す", !cls.has("pressing") && opened.length === 6);
  } finally { delete globalThis.getSelection; }

  // ---- 畳みの開閉（検索・目次で一致したとき）
  const rest = { closest: (sel) => (sel === ".fold-rest" ? rest : null) };
  const opens = [];
  const host = { fold: { isOpen: () => false, open: (animate) => opens.push(animate) } };
  rest.closest = (sel) => (sel === ".fold-rest" ? rest : sel === ".fold" ? host : null);
  const inside = { closest: (sel) => (sel === ".fold-rest" ? rest : null) };
  t.ok("畳まれた部分の中の一致は、動かさずに開く", revealFold(inside) === true && opens.length === 1 && opens[0] === false);
  host.fold.isOpen = () => true;
  t.ok("開いていれば何もしない", revealFold(inside) === false && opens.length === 1);
  t.ok("畳みの外の要素は対象にしない", revealFold({ closest: () => null }) === false);

  // ---- 送った直後の画像の枠
  const at = (w, h) => frameSize(w, h, 240);
  t.ok("枠の寸法: 縦横から縮小の最大（240 × 144）に収める", JSON.stringify(at(960, 540)) === JSON.stringify({ width: 240, height: 135, known: true })
    && at(300, 600).height === 144 && at(300, 600).width === 72);
  t.ok("枠の寸法: 小さい画像は拡大しない", at(100, 50).width === 100 && at(100, 50).height === 50);
  t.ok("枠の寸法: 縦横が分からなければ 240 × 144（5:3）で、分かっていないことを覚える", JSON.stringify(at(0, 0)) === JSON.stringify({ width: 240, height: 144, known: false }));
  t.ok("枠の寸法: 700px 以下の最大は 220 幅", frameSize(960, 540, 220).width === 220);
  const html = pendingImageHtml({ name: "shot.png", src: "/local-file?path=C%3A%5Cshot.png", path: "C:\\shot.png", width: 960, height: 540 });
  t.ok("枠は role=img と名前「画像を読み込んでいます: 名前」を持つ", html.includes('role="img"') && html.includes('aria-label="画像を読み込んでいます: shot.png"'));
  t.ok("枠の HTML に名前やパスの危険な字は通さない", !pendingImageHtml({ name: '"><script>x</script>', src: "/a", path: "" }).includes("<script>"));
  t.ok("光を出す時間は 150ms", SLOW_MS === 150);
}
