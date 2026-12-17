// プレビューのコメントを送る文（web/comment-text.mjs）と、送った発言のカード（web/user-message.mjs）:
// 送る文の形・会話の言語・読み戻し・ひとことなし・コメントだけ
import { commentMessage, parseCommentBlock, place, whereShort, whereDetail, detailOfWhere, clip, isRefLabel } from "../../web/comment-text.mjs";
import { sentInks, trayGroups, filePlans } from "../../web/preview-ink.mjs";
import { userBodyHtml } from "../../web/user-message.mjs";

export const name = "comment-text";
export const title = "プレビューのコメント: 送る文に足し、送った発言で読み戻してカードにする";

const area = { id: "a", file: "D:/work/figure.png", path: "D:/work/figure.png", name: "figure.png", fileKind: "image", view: "render", kind: "area", x: 0.05, y: 0.05, w: 0.2, h: 0.1, text: "ここの色を薄く" };
const lines = { id: "b", file: "D:/work/app.mjs", path: "D:/work/app.mjs", name: "app.mjs", fileKind: "code", view: "render", kind: "lines", x: 0, y: 0, w: 1, h: 0.1, l1: 3, l2: 5, lines: 40, clip: "export function run() {", text: "" };
const video = { id: "c", file: "D:/work/demo.mp4", path: "D:/work/demo.mp4", name: "demo.mp4", fileKind: "video", view: "render", kind: "point", x: 0.5, y: 0.5, w: 0, h: 0, t: 72.4, text: "ここで止まる" };
const pdf = { id: "d", file: "D:/work/spec.pdf", path: "D:/work/spec.pdf", name: "spec.pdf", fileKind: "pdf", view: "render", kind: "point", x: 0.9, y: 0.9, w: 0, h: 0, page: 2, text: "表が切れる" };

export default async function (t) {
  t.ok("コメントが無ければ本文のまま", commentMessage("見て", [], "ja") === "見て");
  t.ok("場所は中心で決める（左上・中央・右下）", place(area, "ja") === "左上" && place(video, "ja") === "中央" && place(pdf, "en") === "bottom-right");
  t.ok("短い位置: 行・時刻・ページ", whereShort(lines, "ja") === "3–5 行" && whereShort(video, "ja") === "1:12・中央" && whereShort(pdf, "en") === "page 2 · bottom-right",
    [whereShort(lines, "ja"), whereShort(video, "ja"), whereShort(pdf, "en")].join(" / "));
  t.ok("人に見せる短い情報は場所の言葉を含めない（行・時刻・ページだけ）",
    whereDetail(lines, "ja") === "3–5 行" && whereDetail(video, "ja") === "1:12" && whereDetail(pdf, "en") === "page 2"
      && whereDetail(area, "ja") === "" && detailOfWhere("左上") === "" && detailOfWhere("1:12・中央") === "1:12"
      && detailOfWhere("2 ページ・中央") === "2 ページ" && detailOfWhere("page 2 · bottom-right") === "page 2" && detailOfWhere("3–5 行") === "3–5 行",
    [whereDetail(lines, "ja"), whereDetail(video, "ja"), whereDetail(pdf, "en"), whereDetail(area, "ja"), detailOfWhere("左上"), detailOfWhere("1:12・中央"), detailOfWhere("2 ページ・中央"), detailOfWhere("page 2 · bottom-right")].join(" / "));
  t.ok("長い一行は略す", clip("a".repeat(70), "ja").endsWith("（略）") && clip("a".repeat(70), "ja").length === 63);

  const ja = commentMessage("直してください", [area, lines, video, pdf], "ja");
  const jaLines = ja.split("\n");
  t.ok("送る文: 本文・空行・見出し・コメントごとの行", jaLines[0] === "直してください" && jaLines[1] === "" && jaLines[2] === "[コメント 4 件]" && jaLines.length === 7, ja);
  t.ok("範囲は割合と場所をパスと一緒に書く", jaLines[3] === "- コメント 1（D:/work/figure.png・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここの色を薄く」", jaLines[3]);
  t.ok("行は行番号と最初の行、ひとことが無ければ見直してほしいと書く", jaLines[4] === "- コメント 2（D:/work/app.mjs・3〜5 行目「export function run() {」）: （ひとことなし。ここを見直してほしい）", jaLines[4]);
  t.ok("動画は時刻、PDF はページ", jaLines[5].includes("1:12（72.4 秒）・映像の点・中央") && jaLines[6].includes("2 ページ・ページの点・右下"), `${jaLines[5]} / ${jaLines[6]}`);

  const back = parseCommentBlock(ja);
  t.ok("読み戻すと本文だけが残る", back.text === "直してください", JSON.stringify(back.text));
  t.ok("読み戻すとパス・短い位置・ひとことが戻る（ひとことなしは空）",
    JSON.stringify(back.comments) === JSON.stringify([
      { n: 1, path: "D:/work/figure.png", where: "左上", text: "ここの色を薄く" },
      { n: 2, path: "D:/work/app.mjs", where: "3–5 行", text: "" },
      { n: 3, path: "D:/work/demo.mp4", where: "1:12・中央", text: "ここで止まる" },
      { n: 4, path: "D:/work/spec.pdf", where: "2 ページ・右下", text: "表が切れる" },
    ]), JSON.stringify(back.comments));

  const en = commentMessage("", [area, lines], "en");
  t.ok("英語の会話は英語で書き、本文が空ならコメントだけを送ったと書く", en.startsWith("(Sent comments only)\n\n[Comments: 2]\n- Comment 1 (D:/work/figure.png · area on the image · top-left (x 5%, y 5%, w 20%, h 10%)): \"ここの色を薄く\""), en);
  const enBack = parseCommentBlock(en);
  t.ok("英語も読み戻し、コメントだけの印は本文に残さない", enBack.text === "" && enBack.comments.map(c => `${c.path}|${c.where}|${c.text}`).join(",") === "D:/work/figure.png|top-left|ここの色を薄く,D:/work/app.mjs|L3–5|",
    JSON.stringify(enBack));

  t.ok("塊の無い文はそのまま", parseCommentBlock("[コメント] だけ").comments.length === 0);
  const quoted = parseCommentBlock("前に「[コメント 1 件]」と書いた\n[コメント 1 件]\n- コメント 1（x）: 「y」");
  t.ok("本文の中の似た字ではなく末尾の塊を読む", quoted.text === "前に「[コメント 1 件]」と書いた" && quoted.comments.length === 1, JSON.stringify(quoted));

  // ---- 送った発言のカード
  const html = userBodyHtml(ja).html;
  t.ok("送った発言では、塊の字を出さずカードにする", !html.includes("[コメント 4 件]") && (html.match(/class="pv-sent-c"/g) ?? []).length === 4, html);
  t.ok("カードの見出しはファイルを開くリンク", html.includes('data-file-path="D:/work/app.mjs"') && html.includes("<span>app.mjs</span>"), html);
  t.ok("カードの行は番号・ひとこと（行のコメントは行だけ添え、場所の言葉と割合は出さない。ひとことなしは淡い字）",
    html.includes('<span class="pv-tag">2</span><span class="pv-tx pv-tx-none">') && html.includes('<span class="pv-wh">3–5 行</span>') && html.includes('<span class="pv-tx">ここの色を薄く</span>')
      && !html.includes("左上") && !html.includes("x 5%") && !html.includes('<span class="pv-wh">左上</span>'), html);
  const evil = userBodyHtml("x\n\n[コメント 1 件]\n- コメント 1（D:/w/<b>.png・画像の点・中央（x 50%・y 50%））: 「<img src=x onerror=alert(1)>」").html;
  t.ok("ひとこととパスはエスケープする", !evil.includes("<img") && !evil.includes("<b>") && evil.includes("&lt;img"), evil);
  t.ok("同じファイルのコメントは 1 枚のカードにまとめる",
    (userBodyHtml(commentMessage("x", [area, { ...area, id: "e", text: "もう一つ" }], "ja")).html.match(/class="pv-sent-c"/g) ?? []).length === 1);
  t.ok("平文の表示（markdown: false）は今までどおり原文", userBodyHtml(ja, [], { markdown: false }).html.includes("[コメント 4 件]"));

  // ---- ひとことに区切りの字や改行が入っても、送る文と読み戻しが崩れない
  const trickyJa = commentMessage("見て", [{ ...area, id: "j", text: "左（上）: ここを直す" }], "ja");
  const trickyJaLines = trickyJa.split("\n");
  t.ok("日本語: ひとことの「）: 」で位置が切れない", trickyJaLines.length === 4 && trickyJaLines[3] === "- コメント 1（D:/work/figure.png・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「左（上）: ここを直す」", trickyJa);
  const trickyJaBack = parseCommentBlock(trickyJa);
  t.ok("日本語: 「）: 」入りのひとことが読み戻せる",
    trickyJaBack.text === "見て" && JSON.stringify(trickyJaBack.comments) === JSON.stringify([{ n: 1, path: "D:/work/figure.png", where: "左上", text: "左（上）: ここを直す" }]),
    JSON.stringify(trickyJaBack));
  const trickyEn = commentMessage("check", [{ ...area, id: "k", text: "fix (this): here" }], "en");
  const trickyEnBack = parseCommentBlock(trickyEn);
  t.ok("英語: ひとことの「): 」で位置が切れない", trickyEn.split("\n").length === 4 && trickyEnBack.text === "check" &&
    JSON.stringify(trickyEnBack.comments) === JSON.stringify([{ n: 1, path: "D:/work/figure.png", where: "top-left", text: "fix (this): here" }]),
    trickyEn + " / " + JSON.stringify(trickyEnBack));
  const multiline = commentMessage("x", [{ ...area, id: "m", text: "一行目\n二行目\r\n三行目" }], "ja");
  t.ok("ひとことの改行は空白にして 1 行で送る", multiline.split("\n").length === 4 && multiline.includes("「一行目 二行目 三行目」"), multiline);
  const multilineBack = parseCommentBlock(multiline);
  t.ok("改行入りのひとことも読み戻せる", multilineBack.comments.length === 1 && multilineBack.comments[0].text === "一行目 二行目 三行目" && multilineBack.text === "x",
    JSON.stringify(multilineBack));
  const trickyHtml = userBodyHtml(trickyJa).html;
  t.ok("「）: 」入りのひとことはカードの行にそのまま出る（位置の言葉は出さない）", trickyHtml.includes('<span class="pv-tx">左（上）: ここを直す</span>') && !trickyHtml.includes("左上") && !trickyHtml.includes('<span class="pv-wh">'), trickyHtml);

  // ---- パスの無いもの（会話の中の画像・図・コード）は、どの発言の何番目かで指す
  const chatImage = { id: "p", file: "chat:2026-12-17T05:05:00.000Z:image:1", path: "", name: "画像", fileKind: "image", view: "render", kind: "area", x: 0.05, y: 0.05, w: 0.2, h: 0.1, text: "ここを直す", ref: { time: "14:05", what: "image", n: 1 } };
  const chatMermaid = { id: "q", file: "chat:2026-12-17T05:05:00.000Z:mermaid:1", path: "", name: "図", fileKind: "text", view: "render", kind: "lines", x: 0, y: 0, w: 1, h: 0.1, l1: 6, l2: 6, lines: 12, clip: "A --> B", text: "矢印が逆", ref: { time: "14:05", what: "mermaid", n: 1 } };
  const chatJa = commentMessage("直して", [chatImage, chatMermaid], "ja");
  const chatJaLines = chatJa.split("\n");
  t.ok("パスの無い画像は「14:05 の回答の画像 1」で指す", chatJaLines[3].startsWith("- コメント 1（14:05 の回答の画像 1・画像の範囲・左上"), chatJaLines[3]);
  t.ok("パスの無い行のコメントは「ソースの N 行目」と書く", chatJaLines[4].startsWith("- コメント 2（14:05 の回答の図 1（Mermaid）・ソースの 6 行目「A --> B」）"), chatJaLines[4]);
  t.ok("パスの無いものも読み戻せる（指し方がパスの代わりに戻る）",
    JSON.stringify(parseCommentBlock(chatJa).comments.map(c => [c.path, c.where, c.text])) === JSON.stringify([["14:05 の回答の画像 1", "左上", "ここを直す"], ["14:05 の回答の図 1（Mermaid）", "6 行", "矢印が逆"]]),
    JSON.stringify(parseCommentBlock(chatJa).comments));
  const chatEn = commentMessage("fix", [chatImage, chatMermaid], "en");
  t.ok("英語でも指し方と source lines を書き、読み戻せる", chatEn.includes("image 1 in the 14:05 reply") && chatEn.includes("diagram 1 (Mermaid) in the 14:05 reply · source line 6") &&
    parseCommentBlock(chatEn).comments.length === 2, chatEn);
  const chatHtml = userBodyHtml(chatJa).html;
  t.ok("送った発言のカードは、パスの無いものを指し方の名前で出す（ファイルリンクにしない）",
    chatHtml.includes("<span>14:05 の回答の画像 1</span>") && !chatHtml.includes('data-file-path="14:05'), chatHtml);

  // ---- パスの無い絵に印を描き込んだ PNG を添付したとき（web/chat-annotations.mjs）: そのコメントの所に「添付の画像 N」を足す
  const attachedJa = commentMessage("直して", [chatImage, chatMermaid], "ja", new Map([["p", 1]]));
  const attachedJaLines = attachedJa.split("\n");
  t.ok("パスの無い絵に PNG を付けると、そのコメントの所に「添付の画像 N」が入る",
    attachedJaLines[3].startsWith("- コメント 1（14:05 の回答の画像 1・添付の画像 1・画像の範囲・左上"), attachedJaLines[3]);
  t.ok("PNG の無いコメント（行のコメント・パスのあるもの）には入らない",
    attachedJaLines[4].startsWith("- コメント 2（14:05 の回答の図 1（Mermaid）・ソースの 6 行目"), attachedJaLines[4]);
  const attachedPath = commentMessage("見て", [area], "ja", new Map([["a", 1]]));
  t.ok("パスのあるファイルにも PNG の番号（添付の画像 N）が入る",
    attachedPath.includes("- コメント 1（D:/work/figure.png・添付の画像 1・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここの色を薄く」"), attachedPath);
  const attachedPathHtml = userBodyHtml(attachedPath).html;
  t.ok("パスのあるファイルのカードの見出しは、添付の番号を外してファイルリンクにする",
    attachedPathHtml.includes('data-file-path="D:/work/figure.png"') && attachedPathHtml.includes("<span>figure.png</span>")
      && !attachedPathHtml.includes("添付の画像 1</span>"), attachedPathHtml);
  const attachedJaBack = parseCommentBlock(attachedJa);
  t.ok("「添付の画像 N」も読み戻せる（指し方のパスに付く）",
    JSON.stringify(attachedJaBack.comments.map(c => [c.path, c.where, c.text])) ===
      JSON.stringify([["14:05 の回答の画像 1・添付の画像 1", "左上", "ここを直す"], ["14:05 の回答の図 1（Mermaid）", "6 行", "矢印が逆"]]),
    JSON.stringify(attachedJaBack.comments));
  const attachedEn = commentMessage("fix", [chatImage, chatMermaid], "en", { p: 2 });
  t.ok("英語は attached image N を添える（PNG の無いコメントには付けない）",
    attachedEn.includes("image 1 in the 14:05 reply · attached image 2 · area on the image · top-left") &&
      !attachedEn.includes("attached image 1") &&
      parseCommentBlock(attachedEn).comments[0].path === "image 1 in the 14:05 reply · attached image 2", attachedEn);
  t.ok("添付の番号の付いた指し方はファイルリンクにしない",
    isRefLabel("14:05 の回答の画像 1・添付の画像 1") && isRefLabel("14:05 の回答の図 1（Mermaid）・添付の画像 2") &&
      isRefLabel("image 1 in the 14:05 reply · attached image 2") && !isRefLabel("D:/work/a・添付の画像 1.png"));
  const attachedHtml = userBodyHtml(attachedJa).html;
  t.ok("カードの見出しに「添付の画像 N」まで出て、リンクにしない",
    attachedHtml.includes("<span>14:05 の回答の画像 1・添付の画像 1</span>") && !attachedHtml.includes('data-file-path="14:05'), attachedHtml);

  // ---- 場所の言葉: 真ん中の列・行は「上の中ほど」「左の中ほど」のように人が読める形
  const topMid = { ...area, x: 0.4, y: 0.05, w: 0.2, h: 0.1 };
  const bottomMid = { ...area, x: 0.4, y: 0.85, w: 0.2, h: 0.1 };
  const midLeft = { ...area, x: 0.05, y: 0.45, w: 0.1, h: 0.1 };
  const midRight = { ...area, x: 0.85, y: 0.45, w: 0.1, h: 0.1 };
  t.ok("日本語: 上の中ほど・下の中ほど・左の中ほど・右の中ほど",
    place(topMid, "ja") === "上の中ほど" && place(bottomMid, "ja") === "下の中ほど"
      && place(midLeft, "ja") === "左の中ほど" && place(midRight, "ja") === "右の中ほど",
    [place(topMid, "ja"), place(bottomMid, "ja"), place(midLeft, "ja"), place(midRight, "ja")].join(" / "));
  t.ok("英語: top-center・bottom-center・middle-left・middle-right",
    place(topMid, "en") === "top-center" && place(bottomMid, "en") === "bottom-center"
      && place(midLeft, "en") === "middle-left" && place(midRight, "en") === "middle-right",
    [place(topMid, "en"), place(bottomMid, "en"), place(midLeft, "en"), place(midRight, "en")].join(" / "));
  t.ok("場所の言葉は読み戻せる",
    whereShort(topMid, "ja") === "上の中ほど" && whereShort(midLeft, "ja") === "左の中ほど" && whereShort(topMid, "en") === "top-center",
    [whereShort(topMid, "ja"), whereShort(midLeft, "ja"), whereShort(topMid, "en")].join(" / "));
  // 古い形（真ん中の列・行を「上」「top」とだけ書いていた）も読み戻せる
  const oldJa = parseCommentBlock("見て\n\n[コメント 2 件]\n- コメント 1（D:/work/figure.png・画像の点・上（x 50%・y 10%））: 「上を見て」\n- コメント 2（D:/work/figure.png・画像の点・左（x 10%・y 50%））: 「左を見て」");
  t.ok("古い形の履歴（上・左だけ）も読み戻せる（今の言葉に直す）",
    oldJa.text === "見て" && oldJa.comments.map(c => c.where).join(",") === "上の中ほど,左の中ほど",
    JSON.stringify(oldJa.comments));
  const oldEn = parseCommentBlock("check\n\n[Comments: 2]\n- Comment 1 (D:/work/figure.png · point on the image · top (x 50%, y 10%)): \"a\"\n- Comment 2 (D:/work/figure.png · point on the image · right (x 90%, y 50%)): \"b\"");
  t.ok("英語の古い形（top・right だけ）も読み戻せる",
    oldEn.comments.map(c => c.where).join(",") === "top-center,middle-right", JSON.stringify(oldEn.comments));

  // ---- 書き込み（線・四角）を、コメントと同じ束・送る文・カードに載せる
  const meta = { path: "D:/work/figure.png", name: "figure.png", fileKind: "image", dw: 1000, dh: 500 };
  const inkLine = { t: "line", c: "red", pts: [[100, 100], [500, 100]] };
  const inkRect = { t: "rect", c: "blue", x: 100, y: 300, w: 200, h: 100 };
  const entries = [{ key: "chat|D:/work/figure.png|render", file: "D:/work/figure.png", view: "render", items: [inkLine, inkRect], meta }];
  const inks = sentInks([area], entries);
  t.ok("束はファイルごとにコメント → 書き込みの並びで、書き込みの番号は 1 から",
    inks.length === 2 && inks[0].ink === "line" && inks[1].ink === "rect" && inks[0].x === 0.1 && inks[0].y === 0.2 && inks[0].w === 0.4 && inks[0].h === 0,
    JSON.stringify(inks));
  const inkGroups = trayGroups([area], entries);
  t.ok("束の組はコメントのファイルが先で、コメントの後に書き込みが入る",
    inkGroups.length === 1 && inkGroups[0].comments.length === 1 && inkGroups[0].inks.length === 2 && inkGroups[0].inks.map(r => r.n).join(",") === "1,2",
    JSON.stringify(inkGroups.map(g => ({ file: g.file, c: g.comments.length, i: g.inks.length }))));
  const inkAttached = new Map([["a", 2], ["file:D:/work/figure.png", 2]]);
  const inkJa = commentMessage("見て", [area], "ja", inkAttached, inks);
  const inkJaLines = inkJa.split("\n");
  t.ok("送る文: 見出しにコメントと書き込みの件数、コメントの後に書き込みの行（ファイル・添付の番号・種類・場所）",
    inkJaLines[2] === "[コメント 1 件・書き込み 2 件]"
      && inkJaLines[3] === "- コメント 1（D:/work/figure.png・添付の画像 2・画像の範囲・左上（x 5%・y 5%・幅 20%・高さ 10%））: 「ここの色を薄く」"
      && inkJaLines[4] === "- 書き込み 1（D:/work/figure.png・添付の画像 2・線・左上（x 10%・y 20%・幅 40%・高さ 0%））"
      && inkJaLines[5] === "- 書き込み 2（D:/work/figure.png・添付の画像 2・四角・左下（x 10%・y 60%・幅 20%・高さ 20%））",
    inkJa);
  const inkBack = parseCommentBlock(inkJa);
  t.ok("書き込みも読み戻せる（番号・パス・短い位置・種類）",
    inkBack.text === "見て" && inkBack.comments.length === 1 && JSON.stringify(inkBack.inks) === JSON.stringify([
      { n: 1, path: "D:/work/figure.png・添付の画像 2", where: "左上", kind: "line" },
      { n: 2, path: "D:/work/figure.png・添付の画像 2", where: "左下", kind: "rect" },
    ]), JSON.stringify(inkBack));
  const inkOnly = commentMessage("", [], "ja", null, inks);
  t.ok("書き込みだけでも送れる（本文が空ならコメントだけを送ったと書き、見出しは書き込みの件数）",
    inkOnly.startsWith("（コメントだけを送りました）\n\n[書き込み 2 件]\n- 書き込み 1（D:/work/figure.png・線・左上（x 10%・y 20%・幅 40%・高さ 0%））"), inkOnly);
  t.ok("書き込みだけの送る文も読み戻せる",
    parseCommentBlock(inkOnly).comments.length === 0 && parseCommentBlock(inkOnly).inks.length === 2, JSON.stringify(parseCommentBlock(inkOnly)));
  const inkEn = commentMessage("check", [area], "en", new Map([["a", 1], ["file:D:/work/figure.png", 1]]), inks);
  t.ok("英語: [Comments: 1 · Markup: 2] と Markup の行（line / rectangle）",
    inkEn.includes("[Comments: 1 · Markup: 2]")
      && inkEn.includes("- Markup 1 (D:/work/figure.png · attached image 1 · line · top-left (x 10%, y 20%, w 40%, h 0%))")
      && inkEn.includes("- Markup 2 (D:/work/figure.png · attached image 1 · rectangle · bottom-left (x 10%, y 60%, w 20%, h 20%))"),
    inkEn);
  const inkEnBack = parseCommentBlock(inkEn);
  t.ok("英語の書き込みも読み戻せる",
    inkEnBack.inks.length === 2 && inkEnBack.inks[0].kind === "line" && inkEnBack.inks[0].where === "top-left"
      && inkEnBack.inks[1].kind === "rect" && inkEnBack.inks[1].where === "bottom-left", JSON.stringify(inkEnBack.inks));
  const inkHtml = userBodyHtml(inkJa).html;
  t.ok("履歴のカード: 同じファイルの 1 枚に、コメントの後に書き込みの行（種類）が出る。場所の言葉と割合は出さない",
    (inkHtml.match(/class="pv-sent-c"/g) ?? []).length === 1
      && inkHtml.includes('data-file-path="D:/work/figure.png"')
      && inkHtml.includes('<div class="pv-c-row ink"><span class="pv-kd">線</span></div>')
      && inkHtml.includes('<div class="pv-c-row ink"><span class="pv-kd">四角</span></div>')
      && !inkHtml.includes("左上") && !inkHtml.includes("左下") && !inkHtml.includes("x 10%")
      && inkHtml.indexOf("ここの色を薄く") < inkHtml.indexOf("線</span>"),
    inkHtml);
  t.ok("PNG にするファイルは、書き込みかコメントの札があるパスのあるファイル（1 ファイル 1 枚・表示は render を選ぶ）",
    JSON.stringify(filePlans([area], entries).map(p => [p.id, p.view, p.commentIds])) === JSON.stringify([["D:/work/figure.png", "render", ["a"]]]),
    JSON.stringify(filePlans([area], entries)));
}
