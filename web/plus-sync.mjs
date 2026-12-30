// 設定 › Pleiad Plus の「同期」のまとまり。
// 時刻・容量・確認コードと同期状態の表示用の純粋な関数。描画は PlusSync.tsx。
// スイッチはアカウントの sync.enabled（status.account.sync）、状態は getSyncStatus() の形。
// 人に鍵を意識させない: 画面には「鍵」と出さない。状態はスイッチの行の中の 1 行で、動いている間の見え方は 4 つだけ:
//   同期済み · {時刻}（idle）／同期しています…（syncing）／ほかの PC の許可を待っています（waiting_key の approval）
//   ／準備しています…（waiting_key の preparing・restarted。preparing に startsAt があれば「· {時刻} に始まります」）
// 止まっているときも同じ場所の 1 行に、理由とこのあとを続けて書く（stoppedLine）
// waiting_key の中身（status.wait.kind）:
//   approval  → 開く PC の名前（3 台まで）。確認コードの途中なら「{PC} の画面で、この数字を確かめて許可してください」と数字。
//               許可されなかった（deniedAt）ら 1 時間待つことを出す
//   preparing → relogin なら「ログインし直してください」とログインのボタン。ほかは状態の行だけ
//   restarted → 前の K の PC（scene 04）。「{name} で同期が始め直されました」と「{name} と同期する」（人が押すまで移らない）
// この PC が外された・活動していないが今の K を持っていて、ほかの PC が始め直そうとしている（status.recoveryAlert。scene 05）
//   → 知らせと「止める」。状態の行は出さない
// 容量の上限（quota）は、使った量と上限、新しく変えたものは送られないことを出す（ボタンは出さない）
// stopped（アカウントの停止で止まっている）は誤りにしない。Plus と分かり直せば自動で回し直すので、ボタンも出さない
// update_required（この版では使えない api）→ 更新を促す。error の api_downgraded（券を取れた後に api が前の版を名乗った）→ 「同期できませんでした」
import { t, lang } from './i18n.mjs';

const MB = 1024 * 1024;
/** バイト数を「x.x MB」に（小数 1 桁。tests/unit/plus-sync-ui.mjs が試す） */
export const megaBytes = n => `${(Math.max(0, Number(n) || 0) / MB).toFixed(1)} MB`;

/** 最後の同期の時刻: 今日なら時刻だけ、それより前なら日付つき（表示の言語に従う） */
export function syncTimeText(iso, { lang: l = lang, now = new Date() } = {}) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay
    ? new Intl.DateTimeFormat(l, { hour: '2-digit', minute: '2-digit' }).format(d)
    : new Intl.DateTimeFormat(l, { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
}

/** 確認コードを 3 桁ずつに分ける（「731 058」。ほかの PC の許可の窓と同じ区切り）。6 桁でなければそのまま */
export function syncCodeText(code) {
  const s = String(code ?? '');
  return /^\d{6}$/.test(s) ? `${s.slice(0, 3)} ${s.slice(3)}` : s;
}

const PLATFORMS = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
/** 台帳の platform（win32・darwin・linux）の名前。知らない値はそのまま */
export const pcPlatform = p => PLATFORMS[p] ?? (typeof p === 'string' ? p : '');

/** PC の名前。無ければ「名前の無い PC」 */
export const pcName = name => (typeof name === 'string' && name ? name : t('settings.plus.syncUnnamedPc'));

/** PC の名前を「a」「a か b」「a・b か c」に（3 台まで。copy の syncNamesOr・syncNamesOrMore） */
export function pcNames(names) {
  const n = (Array.isArray(names) ? names : []).slice(0, 3).map(pcName);
  if (n.length <= 1) return n[0] ?? '';
  if (n.length === 2) return t('settings.plus.syncNamesOr', { a: n[0], b: n[1] });
  return t('settings.plus.syncNamesOrMore', { a: n[0], b: n[1], c: n[2] });
}

/** 止まっている理由と、このあとどうなるかを 1 行に */
const both = (title, detail) => t('settings.plus.syncLine', { title, detail });

/** 同期できていないときの 1 行。直しが要る・送れていないものは fail（強い字と「!」）、待てば戻るものは off（弱い字） */
function stoppedLine(s, alert) {
  const line = (kind, title, detail) => ({ kind, text: both(title, detail) });
  switch (s.state) {
    case 'update_required': return line('fail', t('settings.plus.syncUpdateRequired'), t('settings.plus.syncUpdateRequiredHint'));
    case 'quota': return line('fail', t('settings.plus.syncQuota', { used: megaBytes(s.totalBytes), limit: megaBytes(s.limitBytes) }), t('settings.plus.syncQuotaNote'));
    case 'stopped': return line('off', t('settings.plus.syncStopped'), s.error === 'not_plus' ? t('settings.plus.syncStoppedNotPlus') : t('settings.plus.syncStoppedDisabled'));
    case 'error': return s.error === 'unavailable' ? line('off', t('settings.plus.paused'), t('settings.plus.syncPausedNote'))
      : line('fail', t('settings.plus.syncFailed'), s.error === 'network' ? t('settings.plus.syncErrUnavailable') : s.error === 'rate_limited' ? t('settings.plus.syncErrRetry')
        : s.error === 'api_downgraded' ? t('settings.plus.syncErrServer') : t('settings.plus.syncErrOther'));
    case 'unregistered': return alert ? null : line('off', t('settings.plus.syncUnregistered'), t('settings.plus.syncUnregisteredHint'));
    default: return alert ? null : { kind: 'off', text: t('settings.plus.syncOff') };
  }
}

/**
 * スイッチの行の中の状態。出さないときは null。alert: ほかの PC が始め直そうとしている知らせを下に出している
 * 戻り値 { kind: ok|wait|spin|off|fail, text }
 */
export function syncStatusLine(s, { now = new Date(), alert = false } = {}) {
  if (!s || s.state === 'disabled') return null;
  if (!['idle', 'syncing', 'waiting_key'].includes(s.state)) return stoppedLine(s, alert);
  if (alert) return null;
  if (s.state === 'idle') return { kind: 'ok', text: t('settings.plus.syncSynced', { time: syncTimeText(s.lastSyncedAt, { now }) }) };
  if (s.state === 'syncing') return { kind: 'spin', text: t('settings.plus.syncing') };
  const w = s.wait ?? null;
  if (w?.kind === 'approval') return { kind: 'wait', text: t('settings.plus.syncWaitApproval') };
  if (w?.kind === 'preparing' && w.startsAt && Date.parse(w.startsAt) > now.getTime()) {
    return { kind: 'spin', text: t('settings.plus.syncPreparingAt', { time: syncTimeText(w.startsAt, { now }) }) };
  }
  return { kind: 'spin', text: t('settings.plus.syncPreparing') };
}
