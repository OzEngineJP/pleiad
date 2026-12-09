// 流れている返事の描き方（web/stream-paint.mjs）。毎コマ全文を innerHTML へ入れ直さず、変わったブロックだけを差し替える。
// 守ること: (1) 流れの終わり（final）の DOM は、全文を 1 回入れたものと同じ。途中のどこで切っても同じ。
//           (2) 確定したブロックの DOM は、次のコマでも同じ要素のまま。
//           (3) コードブロックのコピーの操作は、確定してから付く（書きかけの間は付けない）。
import { JSDOM } from "jsdom";
import { paintStream } from "../../web/stream-paint.mjs";
import { renderAssistantMarkdown, renderAssistantStreamBlocks } from "../../web/render.mjs";
import { renderMarkdown, renderMarkdownStreamBlocks } from "../../web/md-render.mjs";

export const name = "stream-paint";
export const title = "流れている返事は変わったブロックだけ描き直す。終わりの DOM は全文を入れたものと同じ・確定したブロックは作り直さない・コピーの操作は確定してから";

const { document } = new JSDOM("<body></body>").window;
const fresh = () => { const el = document.createElement("div"); document.body.append(el); return el; };
const full = (text) => { const el = fresh(); el.innerHTML = renderAssistantMarkdown(text); return el.innerHTML; };

/** 文面ごとの見本。書きかけの囲み（コードフェンス・表・リスト・引用）と、入れ子と、空 */
const SAMPLES = {
  "空": "",
  "段落だけ": "こんにちは。\n\n二つ目の段落です。",
  "閉じたコード": "前置き\n\n```js\nconst a = 1;\n```\n\n後書き",
  "閉じていないコード": "前置き\n\n```js\nconst a = 1;\nconst b = 2;",
  "言語なしのコード": "```\nplain\n```\n続き",
  "表": "| a | b |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |\n\n表の後ろ",
  "書きかけの表": "| a | b |\n| - | - |\n| 1 |",
  "リスト": "- 一つ目\n- 二つ目\n  - 入れ子\n\n1. 番号\n2. 番号 2",
  "リストの中のコード": "- 手順\n\n  ```sh\n  npm test\n  ```\n- 次",
  "閉じていないリストの中のコード": "- 手順\n\n  ```sh\n  npm test",
  "引用": "> 引用の一行目\n> 二行目\n\n本文",
  "引用の中のコード": "> 例:\n>\n> ```py\n> print(1)\n> ```",
  "閉じた mermaid": "図:\n\n```mermaid\ngraph TD\n  A --> B\n```\n\n説明",
  "閉じていない mermaid": "図:\n\n```mermaid\ngraph TD\n  A --> B",
  "見出しと水平線": "# 見出し\n\n本文\n\n---\n\n## 小見出し\n\n- a",
  "同じ文面の段落の繰り返し": "同じ\n\n同じ\n\n同じ\n\n同じ",
  "コードが 2 つ": "```js\n1\n```\n\n```js\n2\n```\n\n```js\n3",
};

/** 文字列を n 字ずつ流す（段落や囲みの途中で切れる）。各コマで paintStream を呼び、終わりに final で 1 回描く */
function stream(text, step, { onFrame } = {}) {
  const el = fresh();
  for (let i = step; i < text.length; i += step) {
    paintStream(el, text.slice(0, i), false);
    onFrame?.(el, i);
  }
  paintStream(el, text, true);
  return el;
}

export default async function (t) {
  // (0) ブロックごとの HTML を final で連ねると、全文の描画と同じ
  for (const [label, text] of Object.entries(SAMPLES)) {
    t.ok(`${label}: ブロックの HTML を連ねると renderMarkdown と同じ`, renderMarkdownStreamBlocks(text, { final: true }).join("") === renderMarkdown(text));
    t.ok(`${label}: 助手向けの関数でも renderAssistantMarkdown と同じ`, renderAssistantStreamBlocks(text, new Map(), true).join("") === renderAssistantMarkdown(text));
  }

  // (1) どこで何字ずつ流しても、終わりの DOM は全文を入れたものと同じ
  for (const [label, text] of Object.entries(SAMPLES)) {
    for (const step of [1, 3, 7, 40]) {
      t.ok(`${label}: ${step} 字ずつ流した終わりの DOM が全文と同じ`, stream(text, step).innerHTML === full(text));
    }
  }
  {
    // 描き終えた後で、同じ文面をもう一度 final で描いても変わらない・文面が縮んでも（作り直しの再生）全文と同じ
    const el = stream(SAMPLES["表"], 5);
    const before = el.innerHTML;
    paintStream(el, SAMPLES["表"], true);
    t.ok("final を繰り返しても DOM は変わらない", el.innerHTML === before);
    paintStream(el, SAMPLES["段落だけ"], true);
    t.ok("文面が別のものへ置き換わっても、全文を入れたものと同じ", el.innerHTML === full(SAMPLES["段落だけ"]));
    paintStream(el, "", true);
    t.ok("空にすると何も残らない", el.innerHTML === "");
  }

  // (2) 確定したブロックの要素は、次のコマでも同じ要素
  {
    const text = "一つ目の段落\n\n```js\nlet x = 1;\n```\n\n三つ目の段落\n\n四つ目";
    const el = fresh();
    paintStream(el, text.slice(0, text.indexOf("四つ目")), false);
    const kept = [...el.children].slice(0, 2);   // 段落とコードは、後ろに次のブロックが続いたので確定している
    paintStream(el, text.slice(0, text.indexOf("四つ目") + 2), false);
    t.ok("確定したブロック（段落・コード）は同じ要素のまま", kept.every((node, i) => el.children[i] === node));
    const last = el.lastElementChild;
    paintStream(el, text, false);
    t.ok("書きかけの最後のブロックは次のコマで差し替わる", el.lastElementChild !== last && el.lastElementChild.textContent === "四つ目");
    t.ok("途中でも確定したブロックは触らない", kept.every((node, i) => el.children[i] === node));
    // 末尾の段落が伸びても、前のブロックは動かない（長い返事の本題）
    const long = fresh();
    let body = "";
    for (let i = 0; i < 30; i++) body += `段落 ${i}\n\n`;
    paintStream(long, body, false);
    const first = [...long.children].slice(0, 29);
    for (let i = 0; i < 20; i++) { body += "あ"; paintStream(long, body, false); }
    t.ok("末尾が伸びる間、確定した 29 ブロックは同じ要素のまま", first.every((node, i) => long.children[i] === node));
  }

  // (3) コピーの操作は、確定してから付く
  {
    const copies = (el) => el.querySelectorAll("md-code-copy").length;
    const text = "前\n\n```js\nconst a = 1;\n```";
    const el = fresh();
    paintStream(el, text, false);
    t.ok("コードが最後のブロックの間は、コピーの操作を付けない", copies(el) === 0 && el.querySelector(".code-block") !== null);
    paintStream(el, `${text}\n\n後ろの段落`, false);
    t.ok("後ろにブロックが続いて確定したら、コピーの操作が付く", copies(el) === 1);
    const done = fresh();
    paintStream(done, text, false);
    paintStream(done, text, true);
    t.ok("流れの終わり（final）で、最後のコードにもコピーの操作が付く", copies(done) === 1);
    t.ok("コピーの操作は 1 つのコードに 1 つだけ（描き直しで増えない）", stream(SAMPLES["コードが 2 つ"], 4).querySelectorAll("md-code-copy").length === 3 && copies(el) === 1);
    // 流している間、コピーの操作を作り直さない（毎コマ React の根を作らない）
    const el2 = fresh();
    let seen = null, churn = 0;
    const chunk = "```js\nconst a = 1;\n```\n\n";
    let acc = chunk;
    for (let i = 0; i < 15; i++) {
      acc += `段落 ${i}\n\n`;
      paintStream(el2, acc, false);
      const btn = el2.querySelector("md-code-copy");
      if (seen && btn !== seen) churn++;
      seen = btn;
    }
    t.ok("確定したコードのコピーの操作は、流している間 1 度も作り直されない", seen !== null && churn === 0);
  }

  // (4) 見た目の同じさ: 書きかけの間のコードも、確定後と同じ字・同じ並び（操作の有無だけが違う）
  {
    const text = "```js\nconst a = 1;\n```";
    const mid = fresh();
    paintStream(mid, text, false);
    const strip = (html) => html.replace(/<md-code-copy><\/md-code-copy>/g, "");
    t.ok("書きかけと確定後で、コードの中身は同じ（コピーの操作の有無だけが違う）", mid.innerHTML === strip(full(text)));
  }
}
