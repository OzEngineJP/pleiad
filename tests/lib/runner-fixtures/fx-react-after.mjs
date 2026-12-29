// ランナーの試験用: fx-react-leak の後で言語を変えても、残った受け手に巻き込まれない。
import { makeEnv } from "../window-env.mjs";
import { setLanguage } from "../../../web/i18n.mjs";
import { createRequire } from "node:module";
import { createElement, useEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "../react-views.mjs";

export const name = "fx-react-after";
export const title = "ランナーの試験用: React の破棄漏れの後の無関係な suite";

export default async function (t) {
  await setLanguage("en");
  await setLanguage("ja");
  const env = makeEnv();
  const scheduler = createRequire(import.meta.resolve("react-dom/client"))("scheduler");
  let cleaned = false;
  let resumed = false;
  function View() {
    useEffect(() => () => { cleaned = window === env.window; }, []);
    return null;
  }
  try {
    // React が最初の setImmediate でキューを使い切らない状況を必ず作る。
    scheduler.unstable_scheduleCallback(scheduler.unstable_NormalPriority, () => scheduler.unstable_requestPaint());
    scheduler.unstable_scheduleCallback(scheduler.unstable_NormalPriority, () => { resumed = window === env.window; });
    const root = createRoot(env.side);
    flushSync(() => root.render(createElement(View)));
    root.unmount();
  } finally {
    await env.restore();
  }
  t.ok("画面の破棄が window の復元より先に終わる", cleaned);
  t.ok("処理を次の回へ持ち越しても window が残っている", resumed);
}
