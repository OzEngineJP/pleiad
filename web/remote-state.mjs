// 設定 › ホストと端末 › この PC への接続の、状態から文言・分類を決める部分（DOM を持たない。画面は web/ui/frame/settings/RemoteSettings.tsx）。
// 状態はサーバーが持つ（remoteStatus コマンドと、変わるたびに届く remoteStatus イベント）。docs/specs/remote-relay.md。
import { t } from './i18n.mjs';
import qrcode from './vendor/qrcode-generator.mjs';
import { relayHost, deviceIcon } from './remote-parts.mjs';

export { relayHost, deviceIcon };

/** 確認コードを 3 桁ずつに分ける（「482 193」）。6 桁でなければそのまま */
export function formatCode(code) {
  const s = String(code ?? '');
  return /^\d{6}$/.test(s) ? `${s.slice(0, 3)} ${s.slice(3)}` : s;
}

/** 残り時間（m:ss）。過ぎていれば 0:00 */
export function remaining(expiresAt, now = Date.now()) {
  const sec = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000) || 0);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/**
 * QR の点を 1 本の path にする。{ size, d }。size は余白（4 マス）を含む一辺のマス数。
 * 誤り訂正は M（画面から読むので汚れには強くなくてよい。そのぶん点が大きい）
 */
export function qrPath(text) {
  const qr = qrcode(0, 'M');
  qr.addData(String(text), 'Byte');
  qr.make();
  const n = qr.getModuleCount(), quiet = 4;
  let d = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  }
  return { size: n + quiet * 2, d };
}

/** 端末の種類の名前。知らない値はそのまま */
export function platformName(platform) {
  const key = String(platform ?? '').toLowerCase();
  // i18n-dynamic: settings.remote.platform.
  return ['desktop', 'ios', 'android', 'browser'].includes(key) ? t(`settings.remote.platform.${key}`) : String(platform ?? '');
}

/** 中継の設定（URL と秘密）がそろっていて、つながらない（「サーバーへの接続に失敗しました」） */
export function connectionFailed(status) {
  const state = status?.connection?.state;
  return status?.enabled === true && status.configured !== false && (state === 'retrying' || state === 'error');
}

/** 秘密を読めずに止まっている理由（サーバーの文）。止まっていなければ '' */
export function lockedReason(status) {
  const link = [status?.links?.own ?? status?.connection, status?.links?.plus].find(l => l?.error?.code === 'locked');
  return link ? String(link.error.message || t('settings.remote.locked')) : '';
}

/**
 * 端末の一覧の 1 行。{ name, icon, offline }。
 * 「オフライン」は許可がオンで中継にもつながっているのに、端末がつながっていないときだけ（中継につながらないときは中継先の行で伝える）
 */
export function deviceRow(device, status) {
  const reachable = status?.enabled === true && (device?.via === 'plus' ? status.plus?.link?.state === 'connected' : status.connection?.state === 'connected');
  return {
    name: device.name || t('settings.remote.devices.unnamed'),
    icon: deviceIcon(device),
    offline: device?.via === 'plus' ? !device.connected : reachable && !device.connected,
  };
}

/**
 * Pleiad Plus の中継先の行の状態（表の上から最初に当たるもの）。
 * kind: login・getPlus・settings=押せる行、text=注意、off・connecting・ok=点つきの状態の一行。
 * スイッチを切っているときも黙らない（自分の中継サーバーがあれば、スマホはそちらでつながることを添える）
 */
export function plusRemoteLine(plusStatus, remoteStatus) {
  const s = plusStatus ?? {}, plus = remoteStatus?.plus ?? {};
  if (s.needsUpdate) return { kind: 'text', text: t('settings.plus.needsUpdate') };
  if (s.state === 'maintenance') return { kind: 'text', text: t('settings.plus.maintenance') };
  if (!s.signedIn) return { kind: 'login', text: t('settings.remote.plus.login') };
  if (s.account?.status === 'free') return { kind: 'getPlus', text: t('settings.plus.getPlus') };
  if (s.account?.status === 'disabled' || plus.link?.error?.code === 'account' || s.error?.code === 'account') return { kind: 'text', text: t('settings.remote.plus.account') };
  if (plus.host?.state === 'taken') return { kind: 'settings', text: t('settings.plus.hostTaken') };
  // アカウントから外された PC: つなぎ直しても戻らない。Plus の画面の「この PC を登録し直す」へ
  if (plus.host?.state === 'removed') return { kind: 'settings', text: t('settings.plus.hostRemoved') };
  if (plus.connect === false) return { kind: 'off', text: remoteStatus?.relayUrl ? t('settings.remote.state.plusOff') : t('settings.remote.state.off') };
  if (plus.host?.state === 'limit' || plus.link?.error?.code === 'limit' || s.error?.code === 'limit') return { kind: 'text', text: t('settings.plus.hostLimit') };
  // Plus が止まっている（api の 503・中継の 4401 plus unavailable）: つながらないのではなく、再開を待っている
  if (plus.link?.error?.code === 'unavailable') return { kind: 'text', text: t('settings.plus.paused') };
  if (s.reachable === false || plus.link?.state === 'retrying' || plus.link?.state === 'error') return { kind: 'text', text: t('settings.remote.failed') };
  if (plus.link?.state === 'connected') {
    const where = s.account?.email;
    return { kind: 'ok', text: where ? t('settings.remote.state.connected', { where }) : t('settings.remote.state.connectedPlain') };
  }
  return { kind: 'connecting', text: t('settings.remote.plus.connecting') };
}

/** 自分の中継サーバーの状態行。つながらないとき（connectionFailed）は kind 'text' の失敗の一行 */
export function ownRemoteLine(remoteStatus) {
  if (!remoteStatus?.enabled) return null;
  if (connectionFailed(remoteStatus)) return { kind: 'text', text: t('settings.remote.failed') };
  // 秘密を読めずに止まっている（locked）。「未設定」ではないので、理由は画面上部の一行（lockedReason）だけで伝える
  if (remoteStatus.connection?.error?.code === 'locked') return null;
  if (remoteStatus.configured === false || !remoteStatus.relayUrl) return { kind: 'off', text: t('settings.remote.state.notSet') };
  if (remoteStatus.connection?.state === 'connected') return { kind: 'ok', text: t('settings.remote.state.connected', { where: relayHost(remoteStatus.relayUrl) }) };
  return { kind: 'connecting', text: t('settings.remote.plus.connecting') };
}

/**
 * null=status の初期化前、hide=条件行、disabled=状態表示、enabled=操作可。
 * 中継が 4401 account で閉じた（link の error account）だけなら、アカウントは plus と読めているので操作可のまま
 * （切って入れ直すと、止まりを解いてつなぎ直す）
 */
export function plusRemoteToggleMode(plusStatus, remoteStatus) {
  if (!plusStatus) return 'hide';
  const s = plusStatus;
  if (s.needsUpdate || !s.signedIn || s.account?.status === 'free') return 'hide';
  if (s.state === 'maintenance' || s.account?.status === 'disabled' || s.error?.code === 'account'
    || remoteStatus?.plus?.host?.state === 'taken' || remoteStatus?.plus?.host?.state === 'removed') return 'disabled';
  return 'enabled';
}

/** 端末をまとまりに分ける。もう一度の許可が要る端末（reapprove）は Plus のまとまりに入れない */
export function partitionRemoteDevices(devices = []) {
  return {
    plus: devices.filter(d => d.via === 'plus' && !d.reapprove),
    reapprove: devices.filter(d => d.reapprove),
    own: devices.filter(d => d.via !== 'plus' && !d.reapprove),
  };
}

/** 取り消すと一緒に取り消される端末（その端末が許可した端末と、その先） */
export function chainedDevices(id, devices = []) {
  const out = [], seen = new Set([id]);
  for (let i = 0, ids = [id]; i < ids.length; i++) {
    for (const d of devices) {
      if (d.approvedBy !== ids[i] || seen.has(d.id)) continue;
      seen.add(d.id); ids.push(d.id); out.push(d);
    }
  }
  return out;
}

/** 「許可した端末」「取り消した端末」の値。この PC・ほかの端末の名前・分からなければ空（行を出さない） */
export function approverName(approvedBy, approvedByName) {
  if (approvedBy === 'host') return t('settings.remote.detail.thisPc');
  if (!approvedBy) return '';
  return approvedByName || t('settings.remote.devices.unnamed');
}

export const plusRemoteAvailable = plusStatus => plusStatus?.available !== false;
/** 中継先に Pleiad Plus を出すか。Plus が止まって入口が隠れている（available: false）間も、つながりが再開を待っているなら出す */
export const plusRemoteShown = (plusStatus, remoteStatus) => plusRemoteAvailable(plusStatus) || remoteStatus?.plus?.link?.error?.code === 'unavailable';

/** 中継先の一覧に Pleiad Plus の行を出すか（Plus への接続を入れている・つながりを持っている） */
export function plusRelayAdded(plusStatus, remoteStatus) {
  return plusRemoteShown(plusStatus, remoteStatus) && remoteStatus?.plus?.connect === true;
}

/** 中継先の一覧に自分の中継サーバーの行を出すか（URL か登録用の秘密が保存・指定されている） */
export function ownRelayAdded(remoteStatus) {
  return Boolean(remoteStatus?.relayUrl) || remoteStatus?.hasEnrollSecret === true;
}
