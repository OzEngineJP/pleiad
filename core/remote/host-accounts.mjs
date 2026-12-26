// ホストの鍵を、ログインするアカウントごとに持つための覚え（docs/specs/remote-relay.md）。
//
//   <data>/remote/account.json  { version: 1, owner: uid | null, active: uid | null, claimedAt: ISO 時刻 | null }
//     owner     今ある鍵（秘密の置き場の hostKey）と、その端末一覧・取り消した鍵・共有の同意を持つアカウント
//     active    今の鍵を使っているアカウント（最後にログインした人。ログアウトでは変えない）
//     claimedAt owner が hostKey を引き受けた時刻。返却後は、この時刻以降の端末と同意を片付けるまで残す
//
// owner の物は前の版と同じ場所のまま（secrets.json の hostKey・remote/devices.json・remote/revoked.json・shared-host.json）。
// ほかのアカウントは secrets.json の hostKey:<uid> と remote/accounts/<uid の SHA-256 の先頭 32 桁>/ に持つ。
// 鍵とファイルは移さず消さず、account.json の書き換え 1 回でどれを使うかが替わる（途中で落ちても鍵は残る）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const ACCOUNT_FILE = 'account.json';
const LEGACY_KEY = 'hostKey';
const BROKEN_DIR = 'unreadable';
const EMPTY = Object.freeze({ version: 1, owner: null, active: null, claimedAt: null });

const uidOrNull = v => (typeof v === 'string' && v !== '' ? v : null);

/** 起動時に同期で読む（共有の同意の置き場を、読み込みを待たずに決めるため）。無ければ空、読めなければ null */
export function readHostAccount(remoteDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(remoteDir, ACCOUNT_FILE), 'utf8'));
    if (raw?.version !== 1) return null;
    return { version: 1, owner: uidOrNull(raw.owner), active: uidOrNull(raw.active), claimedAt: uidOrNull(raw.claimedAt) };
  } catch (e) {
    return e?.code === 'ENOENT' ? { ...EMPTY } : null;
  }
}

// 初回ログイン前は両方 null。返却した後は active があり、台帳で確認するまで owner は空のまま。
export const keyReleased = state => !state.owner && Boolean(state.active);

/** 今の鍵が前の版と同じ場所（owner の物）か。ログインしたことの無い PC もここ */
export const usesLegacyPlace = state => !state.active || state.active === state.owner;

export const keyNameFor = state => (usesLegacyPlace(state) ? LEGACY_KEY : `${LEGACY_KEY}:${state.active}`);

/**
 * uid に切り替えた後の覚え。持ち主のいない hostKey は、自分の鍵をまだ持たない人が引き受ける
 * @param {string[]} keyNames 秘密の置き場にある hostKey:<uid> の名前
 */
export function switchedTo(state, uid, keyNames, at) {
  const claim = !state.owner && !keyReleased(state) && !keyNames.includes(`${LEGACY_KEY}:${uid}`);
  return { version: 1, owner: claim ? uid : state.owner, active: uid, claimedAt: claim ? at : state.claimedAt };
}

/** アカウントごとの端末一覧などの置き場。state が null（account.json が読めない）なら、誰の物でもない空の場所 */
export function accountPlace(dataDir, state) {
  const remoteDir = path.join(dataDir, 'remote');
  if (state && usesLegacyPlace(state)) return { files: remoteDir, policy: dataDir };
  const name = state ? crypto.createHash('sha256').update(state.active).digest('hex').slice(0, 32) : BROKEN_DIR;
  const dir = path.join(remoteDir, 'accounts', name);
  return { files: dir, policy: dir };
}
