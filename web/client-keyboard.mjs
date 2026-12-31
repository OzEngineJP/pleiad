import { isComposingKey } from './keyboard.mjs';
import { closeDialog } from './motion.mjs';

/**
 * @param {{ getWorkDialog: () => HTMLElement, hasWorkThread: () => boolean, getCurrentId: () => string | null,
 *   focusMainSearch: () => void, focusWorkSearch: () => void }} options
 */
export function watchConversationSearch({ getWorkDialog, hasWorkThread, getCurrentId, focusMainSearch, focusWorkSearch }) {
  function onKeyDown(event) {
    const mac = /Mac/.test(navigator.platform);
    if (event.defaultPrevented || isComposingKey(event) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f' || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
    // 最前面の面を探す: 作業のダイアログだけが開いているときは子の会話、ほかのダイアログがあれば探さない、無ければ本体の会話
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    const inWork = dialogs.length === 1 && dialogs[0] === getWorkDialog() && hasWorkThread();
    if (document.body.classList.contains('settings') || (dialogs.length && !inWork) || (!inWork && !getCurrentId())) return;
    const field = event.target;
    // 入力欄（#prompt。Markdown の編集欄は contenteditable。web/md-editor.mjs）と目次の検索欄では奪う。ほかの入力要素の中では奪わない
    if ((field.matches?.('input,textarea') || field.isContentEditable) && !field.closest?.('#prompt, .toc')) return;
    event.preventDefault();
    (inWork ? focusWorkSearch : focusMainSearch)();
  }
  document.addEventListener('keydown', onKeyDown);
  return () => document.removeEventListener('keydown', onKeyDown);
}

/**
 * モバイル版の殻の戻る（戻るボタン・画面端のスワイプ）。開いている面を手前から 1 つ閉じる:
 * メニュー・浮く面（ダイアログの上に出したものも） → ダイアログ → ファイルのプレビュー・設定 → 引き出し。どれも Esc と同じ閉じ方にする。
 * 閉じるものが無く画面の履歴も戻れなければ何もしない。画面が応答している間は常に取り消し、殻にはアプリを背面へ回させない
 * （ホスト一覧へは戻らない。戻るのはタイトルの下のホスト名から）
 * @param {{ isPreviewOpen: () => boolean, isSettingsOpen: () => boolean, isDrawerOpen: () => boolean,
 *   closeDrawer: () => void, goBack?: () => boolean }} options
 */
export function watchShellBack({ isPreviewOpen, isSettingsOpen, isDrawerOpen, closeDrawer, goBack }) {
  const escape = target => target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
  function onBack(e) {
    e.preventDefault();
    const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
    // ダイアログの上に出したメニュー・シートは、ダイアログより先に閉じる
    const pop = (dialog ?? document).querySelector(".pop.menu, .pop:not([hidden])");
    if (pop) {
      const focus = document.activeElement;
      escape(pop.contains(focus) ? focus : pop);
      // Esc で閉じなければ、ここで止めずに次の面・戻るの判定へ進む
      if (!pop.isConnected || pop.hidden) return;
    }
    if (dialog) {
      if (typeof dialog.requestClose === "function") dialog.requestClose();
      else if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) closeDialog(dialog);
      return;
    }
    if (isPreviewOpen() || isSettingsOpen()) { escape(document); return; }
    if (isDrawerOpen()) { closeDrawer(); return; }
    goBack?.();
  }
  addEventListener("plyremote:back", onBack);
  return () => removeEventListener("plyremote:back", onBack);
}
