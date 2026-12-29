// ランナーの試験用: React の root と言語の受け手をわざと残す（ランナーが破棄し、この suite だけを落とす）。
import { createElement, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { makeEnv } from "../window-env.mjs";
import { createRoot } from "../react-views.mjs";
import { onLanguageChange } from "../../../web/i18n.mjs";

export const name = "fx-react-leak";
export const title = "ランナーの試験用: React の画面の破棄漏れ";

export default async function (t) {
  const env = makeEnv();
  const host = env.document.createElement("div");
  env.document.body.append(host);
  const root = createRoot(host);
  function View() {
    useSyncExternalStore(onLanguageChange, () => 1, () => 1);
    return createElement("div", null, "leak");
  }
  flushSync(() => root.render(createElement(View)));
  onLanguageChange(() => { throw new Error("前の試験の受け手が残っている"); });
  t.ok("画面を描いた", true);
  // root と単独の購読をわざと残す。画面の破棄で React 側の購読は外れる。
  await env.restore();
}
