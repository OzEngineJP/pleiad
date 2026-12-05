// 入力欄の ↑ の呼び出しと、次のメッセージの候補のオン・オフ。値は prefs（composerHistoryRecall・composerSuggestions）。
// 設定の画面は web/ui/frame/settings/InputSettings.tsx。

/** 入力欄の設定の今の値（prefs から。無ければ既定のオン） */
export function inputPrefs(prefs) {
  return { historyRecall: prefs?.composerHistoryRecall !== false, suggestions: prefs?.composerSuggestions !== false };
}
