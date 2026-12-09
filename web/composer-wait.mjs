// 入力欄の待ち（docs/design-system.md「入力欄の待ち」）。
//
// 3 つの場面を 1 か所で持つ。どれも disabled は使わない（無効にすると打鍵が黙って捨てられ、スマホのキーボードが閉じ、
// 変換中の IME が切れる）。
//   busy(kind)  初回の接続待ちとアクセス確認。欄は readonly、箱に aria-busy。
//               初回の接続待ちが 150ms を越えたら弧・待機文言・流れる棒を出す
//   failed()    読み込みに失敗した。欄は書ける。欄の上に理由と「もう一度読む」。送信は読み込めるまで押せない（理由を title に）
//   hold()      設定（作業ディレクトリなど）を保存できず、解決するまで送らせない。欄は書ける。欄の上に強い字の理由と操作
//               （再試行・選び直す・取り消す）。送信は押せない見た目（aria-disabled）で、押されたらこの一行へフォーカスを移す。
//               「再試行」がまた失敗したら focusAction() で出し直した一行の先頭のボタンへ（client.mjs の syncSettingsHold）
// 送った発言の「送信中」・送信待ち・送れなかった、は入力欄ではなく会話の中の吹き出しに出す（docs/design-system.md「送信の表示」）。
// 入力欄は押した瞬間に空になるので、ここで送信を待たせることはない。
//
// DOM は触る要素だけ受け取る（tests/unit/composer-wait.mjs が最小の DOM で回す）。

import { setShownOnChange } from './ui/shown-state.mjs';

/** 隠す。薄くなる間は中身を残し、隠れてから空にする（空の箱が薄れて見えないように）。出し直されていたら空にしない */
function hideThenClear(el, clear) {
  const hiding = setShownOnChange(el, false, { kind: 'fast' });
  if (el.hidden) clear(); else hiding.then(() => { if (el.hidden) clear(); });
}

/**
 * @param {object} o
 * @param {HTMLElement} o.box       入力の箱（.cbox）。aria-busy と data-wait を付ける
 * @param {HTMLTextAreaElement} o.prompt
 * @param {HTMLButtonElement} o.send
 * @param {HTMLElement} o.note      欄の上の一行（.composer-note）
 * @param {HTMLElement} o.busyLine  箱の中の待機表示（.composer-busy）。子に .composer-busy-text を持つ
 * @param {HTMLElement} o.busyText
 * @param {(key: string) => string} o.t
 * @param {(title?: string) => HTMLElement} o.runMark
 * @param {() => void} [o.onChange] 送信の押せる・押せないが変わったとき（client.mjs の syncRunState）
 */
export function createComposerWait({ box, prompt, send, note, busyLine, busyText, t, runMark, onChange = () => {},
  delay = 150, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let mode = null;          // null | 'access' | 'connect' | 'starting' | 'failed'
  let lockedFailure = false;
  let busyTimer = null;
  let sendTitle = null;     // failed の間に差し替える前の title
  let held = null;          // hold() の { text, actions }。読み込みの失敗の一行が優先し、それが消えたら出し直す
  let heldTitle = null;     // hold の間に差し替える前の送信の title
  let offConnectStatus = null; // 初回の接続待ちの間だけ見る Plus の状態の購読

  const syncReadOnly = () => { prompt.readOnly = mode === 'access' || mode === 'connect' || mode === 'starting' || mode === 'failed' && lockedFailure; };

  function clearBusy() {
    clearTimer(busyTimer); busyTimer = null;
    box.removeAttribute('aria-busy');
    delete box.dataset.wait;
    box.removeAttribute('data-wait');
    prompt.removeAttribute('aria-describedby');
    // 弧は走っている間だけ DOM に置く（arc.mjs）。隠れてから外す
    hideThenClear(busyLine, () => { for (const c of [...busyLine.children]) if (c !== busyText) c.remove(); });
  }
  function clearFailed() {
    if (mode !== 'failed') return;
    if (sendTitle !== null) { send.setAttribute('title', sendTitle); sendTitle = null; }
    clearNote();
  }
  function clearNote() { hideThenClear(note, () => note.replaceChildren()); delete note.dataset.kind; note.removeAttribute('data-kind'); note.setAttribute('role', 'status'); paintHeld(); }
  /** 保留の一行を出す（読み込みの失敗の一行が出ていないときだけ） */
  function paintHeld() {
    if (!held || mode === 'failed' || (note.dataset.kind && note.dataset.kind !== 'held')) return;
    note.replaceChildren();
    const b = document.createElement('b');
    b.className = 'composer-note-strong';
    b.textContent = held.text;
    note.append(b, ...held.actions.map((a) => noteButton(a.label, a.onClick)));
    note.dataset.kind = 'held';
    note.setAttribute('role', 'alert');
    note.setAttribute('tabindex', '-1');
    setShownOnChange(note, true, { kind: 'fast' });
  }
  function noteButton(label, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn composer-note-action';
    b.textContent = label;
    b.onclick = onClick;
    return b;
  }

  /** 書いても保てない間。access は会話へのアクセス確認、connect は初回の接続待ち、starting はクラウドの起動待ち */
  function busy(kind) {
    clearFailed();
    clearBusy();
    mode = kind;
    syncReadOnly();
    box.setAttribute('aria-busy', 'true');
    if (kind === 'access') { onChange(); return; }
    // i18n-dynamic: chat.composer.
    busyText.textContent = t(kind === 'starting' ? 'chat.composer.starting' : 'chat.composer.connecting');
    // 読み上げは箱の aria-busy と、欄の説明（待機文言）で伝える
    prompt.setAttribute('aria-describedby', busyText.id);
    busyTimer = setTimer(() => {
      busyTimer = null;
      if (mode !== kind) return;
      box.dataset.wait = kind;
      busyLine.prepend(runMark());
      const bar = document.createElement('span');
      bar.className = 'composer-busy-bar';
      busyLine.append(bar);
      setShownOnChange(busyLine, true, { kind: 'fast' });
    }, delay);
    paintHeld();
    onChange();
  }

  /**
   * 初回の接続待ちの間、Plus の状態を見る。クラウドが止まっていて使える PC も無いときは、
   * 送れば起こすので欄を書けるようにする（開いただけでは起こさない）
   */
  function releaseConnect(status) {
    if (status?.state === 'cloud-stopped' && mode === 'connect') idle();
  }
  function watchConnect(plusHost) {
    if (!plusHost || offConnectStatus) return;
    offConnectStatus = plusHost.subscribeStatus?.(releaseConnect) ?? null;
    releaseConnect(plusHost.status);
  }
  function unwatchConnect() { offConnectStatus?.(); offConnectStatus = null; }

  /** 待ちを解く。失敗の表示も消す */
  function idle() {
    clearFailed();
    clearBusy();
    mode = null;
    syncReadOnly();
    paintHeld();
    onChange();
  }

  /** 読み込みに失敗した。欄は書ける。欄の上に理由と「もう一度読む」、送信の title に理由 */
  function failed(retry, locked = false) {
    clearBusy();
    mode = 'failed';
    lockedFailure = locked;
    syncReadOnly();
    const text = t('chat.composer.historyNotLoaded');
    note.replaceChildren();
    const span = document.createElement('span');
    span.textContent = text;
    note.append(span, noteButton(t('chat.composer.historyRetry'), () => retry()));
    note.dataset.kind = 'failed';
    setShownOnChange(note, true, { kind: 'fast' });
    if (sendTitle === null) sendTitle = send.getAttribute('title') ?? '';
    send.setAttribute('title', text);
    onChange();
  }

  /** 送らせない理由と操作を欄の上に出す。text は強い字の理由、actions は [{ label, onClick }] */
  function hold(text, actions = []) {
    held = { text, actions };
    if (heldTitle === null) heldTitle = send.getAttribute('title') ?? '';
    send.setAttribute('title', text);
    send.setAttribute('aria-disabled', 'true');
    send.classList.add('blocked');
    if (note.dataset.kind === 'held') delete note.dataset.kind;
    paintHeld();
    onChange();
  }
  /** 保留を解く */
  function release() {
    if (!held) return;
    held = null;
    if (heldTitle !== null) { send.setAttribute('title', heldTitle); heldTitle = null; }
    send.removeAttribute('aria-disabled');
    send.classList.remove('blocked');
    if (note.dataset.kind === 'held') clearNote();
    onChange();
  }
  /** 保留の間に送信が押された。理由の一行へフォーカスを移して知らせる */
  function point() {
    if (note.dataset.kind !== 'held') return;
    note.classList.remove('flash');
    void note.offsetWidth;
    note.classList.add('flash');
    note.focus?.();
  }
  /** 保留の一行の先頭の操作（「再試行」）へフォーカスを移す。一行が出ていなければ false */
  function focusAction() {
    if (note.dataset.kind !== 'held' || note.hidden) return false;
    const first = note.querySelector('button');
    if (!first) return false;
    first.focus?.();
    return true;
  }

  return {
    busy, idle, failed, hold, release, point, focusAction, watchConnect, unwatchConnect,
    /** 設定を保存できず送らせない間 */
    get held() { return Boolean(held); },
    get mode() { return mode; },
    /** 送信を押せない（書けない待ち・読み込みの失敗） */
    blocksSend: () => mode !== null,
    /** 欄に字・添付を足してよいか */
    accepts: () => mode === null || mode === 'failed' && !lockedFailure,
  };
}
