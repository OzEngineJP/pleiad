// 人が画面を操作したことを、ホストへ知らせる（app.userActive）。
// クラウドのホストは、仕事も人の操作も 30 分無ければ、画面がつながったままでも止まる（Plus の cloud-runner）。
// その「人の操作」は、ここが知らせる物理の入力（キー・クリック・タップ・ホイール）だけを数える。
// 自動の読み直し・つなぎ直し・ToDo や状態の裏の読み込み・生存確認は、入力ではないので数えない。
// 開きっぱなしのタブが時計を延ばし続けないための、いちばん大事な線。
//
// 知らせるのは REPORT_MS に 1 回まで（止める基準の 30 分より十分短い）。失敗したら次の入力でまた送る。

export const REPORT_MS = 30_000;
/** 人の操作とみなす入力。pointermove・scroll は自動の動き（描き直し・慣性）でも出るので数えない */
export const INPUT_EVENTS = Object.freeze(['keydown', 'pointerdown', 'wheel']);

/**
 * @param send    () => Promise|void   app.userActive を呼ぶ
 * @param target  addEventListener を持つもの（画面の document）
 */
export function createUserActivityReporter({ send, target = globalThis.document, now = Date.now }) {
  let lastAt = null, sending = false, started = false;
  const onInput = (event) => {
    // スクリプトが起こした入力（isTrusted でない）は、人の操作ではない
    if (event.isTrusted === false || sending) return;
    const at = now();
    if (lastAt !== null && at - lastAt < REPORT_MS) return;
    sending = true;
    let sent;
    try { sent = Promise.resolve(send()); } catch { sent = Promise.reject(new Error('send failed')); }
    sent.then(() => { lastAt = at; }, () => {}).finally(() => { sending = false; });
  };
  return {
    start() {
      if (started || !target) return;
      started = true;
      for (const type of INPUT_EVENTS) target.addEventListener(type, onInput, { capture: true, passive: true });
    },
    stop() {
      if (!started) return;
      started = false;
      for (const type of INPUT_EVENTS) target.removeEventListener(type, onInput, { capture: true });
    },
    /** 試験用: 入力を 1 回受け取ったことにする */
    input: onInput,
  };
}
