// Chrome の操作待ちのカード（permission の browserHandoff。core/chrome/handoff.mjs、ADR 0148・0168）。
// 接続の案内（reason: connect。setup / consent / permission / denied）と、人への依頼（asked → operating）の 2 種類を 1 枚で描く。
// 接続の案内は承認の形（「許可　{エージェント} に Chrome への接続を許可しますか？」）で聞き、押したら Pleiad が Chrome の確認に答える（ADR 0218）。
// トグルがオフ（setup）なら「オンにしてつなぐ」で Pleiad がトグルを入れる。確認なしのモードでも、ここは人が押す。
// client.mjs は枠（見出し・置き場・名簿への登録）を作り、中身とボタンはここが持つ。
// 一覧から消えたとき、決着（戻した・つながった・断った・中断）の字を settledLine が決める。
// リモートの端末（client が operateHere を渡す）では「Chrome で操作する」を「この端末で操作する」（右の欄の Chrome の映像で操作する。by: 'device'）と
// 「PC で操作する」に分ける（第 7 段）。
// 人が操作している間のカードは「あなたが操作中」・頼まれた本文・「画面を開く」・「AI に戻す」を出す（戻す入口はどの画面からも届く。ADR 0296）。


// i18n-dynamic: ui:chat.browserHandoff.
const K = 'chat.browserHandoff.';

const REASONS = ['login', 'captcha', 'two_factor', 'payment', 'other'];

/** 依頼の種類の字（login ほか）。知らない値は other */
export const reasonLabel = (t, reason) => t(`${K}reason.${REASONS.includes(reason) ? reason : 'other'}`);

/** カードの見出しの 1 行（一覧・通知・畳んだ後の要約に使う）。agent は頼んだエージェントの名前（分からなければ映像の行と同じ辞書の既定名 browser.agentFallback） */
export function handoffSummary(t, h, agent = '') {
  return h.reason === 'connect' ? t(`${K}connect.lead`) : t(`${K}askedLead`, { agent: agent || t('browser.agentFallback'), reason: reasonLabel(t, h.reason) });
}

/** 見出しの印。接続の案内は承認（承認を待っている）、人への依頼は Chrome の操作待ち */
export const handoffMark = (t, h) => (h?.reason === 'connect' ? t('chat.approval.headingMark') : t(`${K}headingMark`));

/** 決着の 1 行。ev は一覧の決着情報（allow・reason） */
export function settledLine(t, ev) {
  const r = ev?.response;
  if (ev?.allow === true && r?.kind === 'connected' && r.auto) return t(`${K}done.${r.continued ? 'connectedAutoContinued' : 'connectedAuto'}`);
  if (ev?.allow === true && r?.kind === 'connected') return t(`${K}done.${r.continued ? 'connectedContinued' : 'connected'}`);
  if (ev?.allow === true) return t(`${K}done.${r?.continued ? 'resumedContinued' : 'resumed'}`);
  if (ev?.reason === 'aborted') return t(`${K}done.aborted`);
  return t(`${K}done.declined`);
}
