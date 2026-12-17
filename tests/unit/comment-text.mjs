// プレビューのコメントを送る文（web/comment-text.mjs）と、送った発言のカード（web/user-message.mjs）:
// 送る文の形・会話の言語・読み戻し・ひとことなし・コメントだけ
import { commentMessage, parseCommentBlock, place, whereShort, clip, isRefLabel } from "../../web/comment-text.mjs";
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
  t.ok("カードの行は番号・ひとこと・位置（ひとことなしは淡い字）",
    html.includes('<span class="pv-tag">2</span><span class="pv-tx pv-tx-none">') && html.includes('<span class="pv-wh">3–5 行</span>') && html.includes('<span class="pv-tx">ここの色を薄く</span>'), html);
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
  t.ok("「）: 」入りのひとことはカードの行にそのまま出る", trickyHtml.includes('<span class="pv-tx">左（上）: ここを直す</span>') && trickyHtml.includes('<span class="pv-wh">左上</span>'), trickyHtml);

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
  t.ok("パスのあるものには「添付の画像 N」を入れない（PNG を付けない）",
    attachedPath === commentMessage("見て", [area], "ja") && !attachedPath.includes("添付の画像"), attachedPath);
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
}
