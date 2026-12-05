// 同期のエンジン。手元の項目を暗号化して上げ、ほかの PC の項目を受ける。
//
//   手元の覚え: <data>/plus/sync-state.json = { uid, keyId, cursor, items: { <論理名>: { itemId, rev, sha256, deleted, mtime } }, rejoinedAt, sharedTo, purge }
//     rejoinedAt: 前の鍵を持っていて、別の鍵に替わった時刻。覚えを空にしたあと、手元の設定の mtime の代わりに使う
//       （始め直したほかの PC の「初めて上げた設定」に負けないように。初めての PC は 0 のままで、アカウントの設定を採る）
//     sharedTo: 鍵を渡した新しい PC（新しい順に 3 つ { hostId, name, at }。画面には 7 日の間だけ出す）
//     uid: 覚えのアカウント。今の uid と違えば覚えを捨てて最初から（uid の無い前の版の覚えは今の uid に結ぶ）
//     purge: 運ばない論理名（前の版だけが運んでいた ~/.claude/skills・~/.agents/skills・全体の指示ファイル・PC ごとの設定）の覚えを
//       読み込みで外した印。鍵を持っていれば 1 回だけ同期を作り直し（keys.setup の forceNew）、サーバーの古い項目を消した印なしで消す
//     secrets: 秘密情報のアカウントの層（secrets/<sec-id>）の覚え。items とは分けて持つ（前の版のエンジンは読まずに捨てる。
//       前の版は運ばない論理名の覚えを外すと purge で同期を作り直すので、items に入れない）
//     secretsBehind: 受けた秘密情報を置けずに cursor だけ進んだ（値を暗号化できない起動・台帳が別のアカウント）か、
//       secrets の覚えが無い（前の版が書いた覚え・台帳のファイルを失った）。置けるようになった回で、cursor を 0 から受け直す
//   運ぶもの（targets.mjs）: アカウントの範囲の設定と <data>/skills と、秘密情報のアカウントの層。運ばない論理名は、
//     受けない（openItem）・消した印を上げない（changedPaths）・手元から消さない（targets.remove が読まない）。
//     前の版の PC の ~/.claude/skills などは、この版の PC がどう動いても消えない
//   1 回の流れ: 鍵の始め方（keys.setup）→ 宛ての無いホストへ鍵を渡す → 受ける → 上げる。同時に 1 本だけ回す
//   いつ: start（Plus のセッションが plus になったとき）・手元の変更（fs.watch と設定の変更を 5 秒まとめる）・10 分ごと。
//     鍵の受け渡しだけは 5 分ごとにも見る
//   受けた項目（設定・skill・秘密情報）: 手元が前の回から変わっていなければ書く。変わっていれば平文の mtime の新しい方を採る（同じなら相手）。
//     負けた方は残さない。前の版の受け入れ待ち（<data>/plus/sync-inbox）・競合の写し（<data>/plus/sync-conflicts）は読まず、消しもしない
//   秘密情報の held（値を読めない項目）・heldAll（台帳が壊れた・別のアカウント）: 上げず、消した印も上げない。
//     受けた版は手元が変わっていないものとして置きに行く（置けなければ secretsBehind）。
//     受けた値を置ける回では、held の項目を、手元の覚えと同じ版でも起動ごとに 1 回だけ受け直して置き、値を戻す
//   アカウントの停止（403 not_plus・account_disabled）: stop まで行い、状態は stopped（error に理由）。回し直すのは start（index.mjs）
//   登録の外れ（403 forbidden・message host）: 止めて状態は unregistered。onHostLost で上（登録の確かめ直し）へ知らせる。
//     知らせるのは、次にうまく回るまで 1 回だけ（同じ誤りで確かめ直しを繰り返さない）
//   鍵を待つ（waiting_key）: 状態の wait に { kind: approval|preparing|restarted, ... }（keys.mjs の冒頭）。
//     始め直しの時刻（wait.startsAt）があれば、その時刻にも回す（10 分ごとに加えて）
//   v2 の api（同期の券。keys.mjs）: 鍵を持つ PC は、新しい PC の申し込みを approvals に並べ、人が承認したら渡す（approve・deny）。
//     申し込んでいる間（受け取る側）は 15 分まで 10 秒ごと、その後は 1 分ごとに見る。渡す側は、明かされるのを待つ間 3 分まで 5 秒ごとに見る
//   426 update_required（この版では使えない api）: 止めて状態は update_required。回し直すのは start
//   426 api_downgraded（券を取れたアカウントで api が前の版を名乗った）: 止めて状態は error（error: api_downgraded）
//   券を取れない（404 not_found・403 host_removed）は 403 host と同じ（登録が外れた）
//
// ログには論理名・中身・鍵を出さない（項目は itemId だけ）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { writeAtomic } from '../../atomic-file.mjs';
import { itemIdFor, itemPlaintext, encryptItem, decryptItem, ITEM_ID_RX } from './crypto.mjs';
import { skippedName, ITEM_LIMIT_BYTES } from './targets.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const SYNC_DEBOUNCE_MS = 5_000;
export const SYNC_RECEIVE_MS = 10 * MINUTE;
export const SYNC_SHARE_MS = 5 * MINUTE;
export const SYNC_JOIN_POLL_MS = 10_000;
export const SYNC_JOIN_SLOW_MS = MINUTE;
export const SYNC_JOIN_FAST_FOR_MS = 15 * MINUTE;
export const SYNC_CHALLENGE_POLL_MS = 5_000;
export const SYNC_CHALLENGE_FOR_MS = 3 * MINUTE;
const BACKOFF_MAX_MS = 10 * MINUTE;
const PAGE_LIMIT = 200;
const MAX_PAGES = 10_000;
const OWN_WRITE_MS = 10_000;
const ACCOUNT_STOP_CODES = new Set(['not_plus', 'account_disabled']);
const SHARED_KEEP = 3;
const SHARED_SHOW_MS = 7 * DAY;

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const emptyState = (keyId, owner = null) => ({ uid: owner, keyId: keyId ?? null, cursor: 0, items: {} });
/** 秘密情報のアカウントの層の論理名か（覚えを items と分けて持つ） */
const isSecretPath = logical => logical.startsWith('secrets/');

const defaultClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) };
const defaultWatch = (dir, opts, listener) => fs.watch(dir, opts, listener);

/**
 * @param {object} o
 * @param {{ request: Function }} o.client
 * @param {object} o.keys      createSyncKeys の結果
 * @param {object} o.targets   createSyncTargets の結果
 * @param {string} o.dataDir
 * @param {() => string|null} o.uid
 * @param {() => string|null} o.hostId
 * @param {(line: string) => void} [o.log]
 * @param {{ subscribe?: (fn: (keys: string[]) => void) => () => void }} [o.settingsEvents] 設定の変更の配信
 * @param {{ subscribe?: (fn: () => void) => () => void }} [o.secretsEvents] 秘密情報のアカウントの層の、人の変更の配信
 * @param {{ now, setTimeout, clearTimeout }} [o.clock]
 * @param {Function} [o.watch]  fs.watch と同じ形（試験の差し替え用）
 * @param {(status: object) => void} [o.onStatus]
 * @param {() => unknown} [o.onHostLost]  api が 403 host を返した（この PC の登録が外れた）
 */
export function createSyncEngine({ client, keys, targets, dataDir, uid, hostId, log = () => {}, settingsEvents = null, secretsEvents = null,
  clock = defaultClock, watch = defaultWatch, onStatus = () => {}, onHostLost = () => {} }) {
  const plusDir = path.join(dataDir, 'plus');
  const stateFile = path.join(plusDir, 'sync-state.json');

  let active = false;
  let key = null;               // { keyId, key, enc, id }
  let local = null;             // sync-state.json の中身
  let status = { state: 'off', lastSyncedAt: null, totalBytes: 0, limitBytes: 0, error: null, wait: null, sharedTo: [], approvals: [] };
  let quota = false;
  let running = null, again = null;
  let turn = Promise.resolve();   // 回と、鍵の受け渡しの操作を 1 本ずつにする
  let debounceTimer = null, receiveTimer = null, shareTimer = null, retryTimer = null, pollTimer = null, startTimer = null;
  let joinSince = null;         // 鍵を受け取る申し込みを見始めた時刻（v2）
  let challengeSince = null;    // 渡す側として明かされるのを待ち始めた時刻（v2）
  let backoffMs = 0;
  const watchers = new Map();   // dir → watcher
  const ownWrites = new Map();  // 絶対パス → { sha, at }（自分で書いたものを fs.watch が拾っても上げ直さない）
  const ownSettings = new Map(); // 設定の key → at
  const background = new Set();  // 回の外で走る続き（watch の出来事の確かめ・覚えの保存・onHostLost）。idle() が待つ
  const track = p => { background.add(p); void p.finally(() => background.delete(p)).catch(() => {}); return p; };
  const settingsChangedAt = new Map();
  const tooLarge = new Map();   // 論理名 → sha（413 too_large のものは中身が変わるまで上げない）
  const heldRetried = new Set();   // 値を戻しに受け直した held の論理名（held の間は、起動ごとに 1 回だけ受け直す）
  let unsubscribe = null, unsubscribeSecrets = null;
  let hostLostCalled = false;   // 403 host を上へ知らせた（次にうまく回るまで知らせ直さない）

  function setStatus(patch) {
    const next = { ...status, ...patch };
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    try { onStatus({ ...status }); } catch {}
  }

  // ---- 手元の覚え ------------------------------------------------------------------------------------------

  async function loadLocal() {
    if (local) return otherAccount() ? dropOtherAccount() : local;
    try {
      const raw = JSON.parse(await fsp.readFile(stateFile, 'utf8'));
      local = raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object'
        ? { uid: typeof raw.uid === 'string' ? raw.uid : null, keyId: raw.keyId ?? null, cursor: raw.cursor ?? 0, items: raw.items } : emptyState(null);
      if (Number.isFinite(raw?.rejoinedAt)) local.rejoinedAt = raw.rejoinedAt;
      if (Array.isArray(raw?.sharedTo)) {
        local.sharedTo = raw.sharedTo.filter(s => typeof s?.hostId === 'string' && Number.isFinite(s.at))
          .map(s => ({ hostId: s.hostId, name: typeof s.name === 'string' ? s.name : null, at: s.at })).slice(0, SHARED_KEEP);
      }
      if (raw?.purge === true) local.purge = true;
      const secretRecs = raw?.secrets && typeof raw.secrets === 'object' && !Array.isArray(raw.secrets) ? raw.secrets : null;
      for (const [logical, rec] of Object.entries(secretRecs ?? {})) if (isSecretPath(logical) && rec && typeof rec === 'object') local.items[logical] = rec;
      // secrets の無い覚え（前の版が書いた）: 前の版は秘密情報を受けずに cursor を進めている
      const started = local.cursor !== 0 && local.cursor !== '0' && local.cursor != null;
      if (raw?.secretsBehind === true || (!secretRecs && started)) local.secretsBehind = true;
    } catch { local = emptyState(null); }
    if (otherAccount()) return dropOtherAccount();
    // 運ばない論理名の覚えを、消した印を上げずに外す（前の版の dropped も読まない）。
    // 秘密情報の覚えは、口が無くても外さない（外すと同期を作り直し、ほかの PC の秘密情報をサーバーから消す）
    const kept = Object.entries(local.items).filter(([logical]) => isSecretPath(logical) || targets.carried(logical));
    if (kept.length !== Object.keys(local.items).length) {
      local.items = Object.fromEntries(kept);
      local.purge = true;
      await saveLocal();
    }
    showShared();
    return local;
  }
  /** 覚えが別のアカウントのもの（uid の無い前の版の覚えは今の uid のものと見る） */
  const otherAccount = () => !!local?.uid && !!uid() && local.uid !== uid();
  /** 別のアカウントの覚え: 捨てて最初から */
  async function dropOtherAccount() {
    local = emptyState(null, uid());
    setStatus({ sharedTo: [] });
    await saveLocal();
    return local;
  }
  async function saveLocal() {
    if (!local) return;
    if (!local.uid && uid()) local.uid = uid();
    // 秘密情報の覚えは secrets に分ける（前の版のエンジンは items だけを読む）
    const { secretsBehind, ...rest } = local;
    const items = {}, secrets = {};
    for (const [logical, rec] of Object.entries(local.items)) (isSecretPath(logical) ? secrets : items)[logical] = rec;
    await fsp.mkdir(plusDir, { recursive: true });
    await writeAtomic(stateFile, `${JSON.stringify({ ...rest, items, secrets, ...(secretsBehind ? { secretsBehind: true } : {}) })}\n`);
  }

  /** 鍵を渡した PC のうち、7 日の間のものを状態に出す */
  function showShared() {
    const since = clock.now() - SHARED_SHOW_MS;
    const shown = (local?.sharedTo ?? []).filter(s => s.at > since)
      .map(s => ({ hostId: s.hostId, name: s.name, at: new Date(s.at).toISOString() }));
    setStatus({ sharedTo: shown });
  }

  /** keys.sharePending が鍵を新しい PC に渡した */
  function noteShared({ hostId: to, name = null } = {}) {
    if (!local || typeof to !== 'string') return;
    local.sharedTo = [{ hostId: to, name, at: clock.now() }, ...(local.sharedTo ?? []).filter(s => s.hostId !== to)].slice(0, SHARED_KEEP);
    showShared();
    void track(saveLocal().catch(() => {}));
  }

  /** 回と、鍵の受け渡しの操作を 1 本ずつ通す */
  function exclusive(fn) {
    const p = turn.then(fn, fn);
    turn = p.catch(() => {});
    return p;
  }

  // ---- 誤り -----------------------------------------------------------------------------------------------

  /** 回の途中の誤りを状態とやり直しの予定にする */
  function handleRunError(e) {
    const code = e?.code ?? 'error';
    if (e?.status === 403 && e.message === 'sync_disabled') { setStatus({ state: 'disabled', error: null, wait: null }); return; }
    if (e?.status === 426) {
      // この版では使えない api（受け入れの v2 が要る）: 止めて更新を促す。
      // 券を取れたアカウントで api が前の版を名乗った（api_downgraded）: 前の版の道で K を渡さず、誤りとして止める
      const why = code === 'api_downgraded' ? 'api_downgraded' : 'update_required';
      log(`sync stopped (${why})`);
      halt();
      setStatus({ state: why === 'api_downgraded' ? 'error' : 'update_required', error: why, wait: null, approvals: [] });
      return;
    }
    if ((e?.status === 403 && (e.message === 'host' || e.code === 'host_removed')) || (e?.ticket && e.status === 404)) {
      // この PC の登録が外れた: やり直しを重ねず止め、上へ知らせる（登録し直したら index.mjs が start から回す）
      log('sync stopped (host)');
      halt();
      setStatus({ state: 'unregistered', error: null, wait: null, approvals: [] });
      if (!hostLostCalled) {
        hostLostCalled = true;
        try { void track(Promise.resolve(onHostLost()).catch(() => {})); } catch {}
      }
      return;
    }
    if (ACCOUNT_STOP_CODES.has(code)) {
      // アカウントが Plus で使えない: 止める（タイマーも watch も外す）。Plus と分かり直したら index.mjs が start から回す
      log(`sync stopped (${code})`);
      stop({ reason: code });
      return;
    }
    if (code === 'unauthenticated' || e?.status === 401) {
      // セッションの扱い（B1）に従う。ここでは止めるだけ
      log(`sync stopped (${code})`);
      setStatus({ state: 'error', error: code });
      clearTimers();
      return;
    }
    if (e?.status === 429) {
      setStatus({ state: 'error', error: code });
      scheduleRetry(Math.max(1, Number(e.retryAfter) || 60) * 1000);
      return;
    }
    // 503・ネットの誤り・そのほか: 1 分・2 分・4 分…最大 10 分で張り直す
    backoffMs = Math.min(BACKOFF_MAX_MS, backoffMs ? backoffMs * 2 : MINUTE);
    log(`sync error (${code}${e?.status ? ` ${e.status}` : ''})`);
    setStatus({ state: 'error', error: code });
    scheduleRetry(backoffMs);
  }

  // ---- 受ける ---------------------------------------------------------------------------------------------

  /**
   * 受けた項目の平文。開けない・形が違う・運ばない論理名（前の版の PC が上げた ~/.claude/skills など）→ null。
   * 暗号文の無いもの（中身の無い消した印）は受けない: 消すことも、暗号文の中の deleted だけを信じる。
   * サーバーの deleted が暗号文の中と食い違うものも受けない
   */
  function openItem(it) {
    if (typeof it.ciphertext !== 'string' || !it.ciphertext) return null;
    const plain = decryptItem({
      encKey: key.enc, idKey: key.id, keyId: key.keyId, uid: uid(), itemId: it.itemId, rev: it.rev, ciphertext: it.ciphertext,
      validPath: p => targets.carried(p),
    });
    if (!plain || (it.deleted !== undefined && it.deleted !== plain.deleted)) return null;
    return plain;
  }

  function localMtime(logical, entry) {
    if (!entry) return clock.now();   // 手元で消した: 気づいた今
    if (entry.kind === 'setting') return settingsChangedAt.get(logical) ?? (local.items[logical] ? Date.parse(local.items[logical].mtime) || 0 : (local.rejoinedAt ?? 0));
    return entry.mtimeMs ?? clock.now();
  }

  /** 受けた項目を手元に置く。自分で書いたものを、手元の変更として上げ直さない印を付ける（秘密情報は配信の側で、受けた変更を知らせない） */
  async function applyRemote(logical, plain) {
    const abs = targets.localFile(logical);
    const own = () => {
      if (abs) ownWrites.set(abs, { sha: plain.deleted ? null : sha256(plain.content), at: clock.now() });
      else if (logical.startsWith('settings/')) ownSettings.set(logical.slice('settings/'.length), clock.now());
    };
    own();
    if (plain.deleted) return targets.remove(logical);
    const done = await targets.write(logical, plain.content, plain.mtime);
    if (done && abs && active) ensureWatchers();   // 置き場のフォルダーを今作ったときは、ここから見張る
    return done;
  }

  /** restart: cursor を 0 から受け直す（secretsBehind を埋める。進めた cursor は覚える）。retry: 同じ版でも置き直す held の論理名 */
  async function receive(scan, { since, restart = false, retry = null } = {}) {
    const receivingKey = key;
    let cursor = since ?? (restart ? 0 : local.cursor ?? 0);
    let rekey = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const out = await client.request('GET', `/v1/sync/items?since=${encodeURIComponent(cursor)}&limit=${PAGE_LIMIT}`);
      if (key !== receivingKey) return { rekey: false };
      const items = Array.isArray(out?.items) ? out.items : [];
      for (const it of items) {
        if (key !== receivingKey) return { rekey: false };
        if (!it || !ITEM_ID_RX.test(String(it.itemId)) || !Number.isSafeInteger(it.rev) || it.rev < 1) continue;
        if (it.keyId !== key.keyId) { rekey = true; continue; }
        const plain = openItem(it);
        if (!plain) { log(`sync item rejected ${it.itemId}`); continue; }
        await receiveOne(it, plain, scan, retry);
      }
      if (out?.cursor !== undefined && out.cursor !== null) cursor = out.cursor;
      if (since === undefined) local.cursor = cursor;
      if (!out?.more) break;
    }
    return { rekey };
  }

  /** 秘密情報の項目を、上げず・消した印も上げない（値を読めない・台帳が壊れた・別のアカウント）か */
  const heldPath = (scan, logical) => {
    if (!isSecretPath(logical)) return false;
    const hold = scan.secretsHold;
    return !hold || hold.heldAll || hold.held.has(logical);
  };
  const kindOf = logical => (logical.startsWith('settings/') ? 'setting' : isSecretPath(logical) ? 'secret' : 'file');

  async function receiveOne(it, plain, scan, retry = null) {
    const logical = plain.path;
    const rec = local.items[logical];
    // 値を読めない手元の秘密情報（held）は、覚えと同じ版でも置き直して、サーバーの版から値を戻す
    const reapply = Boolean(retry?.has(logical)) && heldPath(scan, logical) && rec?.rev === it.rev && !rec.deleted && !plain.deleted;
    if (rec && rec.rev >= it.rev && !reapply) return;   // もう持っている版（自分が上げたものを含む）
    // 読めない手元の秘密情報は、前の回から変わっていないものとして扱う（受けた版を置きに行く。置けば値も戻る）
    const held = heldPath(scan, logical);
    const entry = held ? null : scan.get(logical) ?? null;
    const remoteSha = plain.deleted ? null : sha256(plain.content);
    const recSha = rec ? (rec.deleted ? null : rec.sha256) : undefined;
    const localSha = held ? recSha : entry ? sha256(entry.content) : null;
    const localChanged = held ? false : rec ? localSha !== recSha : entry !== null;
    const record = () => { local.items[logical] = { itemId: it.itemId, rev: it.rev, sha256: remoteSha, deleted: plain.deleted, mtime: plain.mtime }; };
    const notApplied = () => {
      log(`sync item not applied ${it.itemId}`);
      // 置けない起動・台帳では cursor だけが進むので、置けるようになった回で受け直す
      const hold = scan.secretsHold;
      if (isSecretPath(logical) && hold && (!hold.canApply || hold.heldAll)) local.secretsBehind = true;
    };

    if (!localChanged || localSha === remoteSha) {
      if ((reapply || localSha !== remoteSha) && !(await applyRemote(logical, plain))) { notApplied(); return; }
      record();
      if (plain.deleted) scan.delete(logical);
      else scan.set(logical, { kind: entry?.kind ?? kindOf(logical), content: plain.content, mtimeMs: Date.parse(plain.mtime) });
      return;
    }
    // 競合: 平文の mtime の新しい方を採る（同じなら相手）
    const mine = localMtime(logical, entry);
    const theirs = Date.parse(plain.mtime) || 0;
    if (theirs >= mine) {
      if (!(await applyRemote(logical, plain))) { notApplied(); return; }
      record();
      if (plain.deleted) scan.delete(logical);
      else scan.set(logical, { kind: entry?.kind ?? kindOf(logical), content: plain.content, mtimeMs: theirs });
    } else {
      record();   // 相手の rev を土台にして、上げる段で手元の版を上げ直す
      if (entry?.kind === 'setting') settingsChangedAt.set(logical, mine);
    }
  }

  // ---- 上げる ---------------------------------------------------------------------------------------------

  /** 1 項目を上げる。戻り値: 'ok' | 'conflict' | 'rekey' | 'skip' | 'quota' */
  async function uploadOne(logical, entry) {
    const rec = local.items[logical];
    const deleted = !entry;
    const sha = deleted ? null : sha256(entry.content);
    const baseRev = rec?.rev ?? 0;
    const itemId = rec?.itemId ?? itemIdFor(key.id, logical);
    const mtime = deleted ? clock.now() : (entry.kind === 'setting' ? (settingsChangedAt.get(logical) ?? (rec ? clock.now() : (local.rejoinedAt ?? 0))) : entry.mtimeMs);
    const plaintext = itemPlaintext({ path: logical, mtime, deleted, content: entry?.content ?? null, from: hostId() });
    // 平文（JSON にした形）が 1MB を超える項目は運ばない（api にも送らない）
    if (Buffer.byteLength(JSON.stringify(plaintext), 'utf8') > ITEM_LIMIT_BYTES) {
      tooLarge.set(logical, sha);
      log(`sync item too large ${itemId}`);
      return 'skip';
    }
    const ciphertext = encryptItem({ encKey: key.enc, keyId: key.keyId, uid: uid(), itemId, rev: baseRev + 1, plaintext });
    try {
      const out = await client.request('PUT', `/v1/sync/items/${itemId}`, { body: { baseRev, keyId: key.keyId, ciphertext, deleted, hostId: hostId() } });
      local.items[logical] = { itemId, rev: Number.isInteger(out?.rev) ? out.rev : baseRev + 1, sha256: sha, deleted, mtime: plaintext.mtime };
      tooLarge.delete(logical);
      return 'ok';
    } catch (e) {
      if (e?.status === 409 && e.code === 'conflict') return e.message === 'keyId' ? 'rekey' : 'conflict';
      if (e?.status === 413 && e.code === 'too_large') { tooLarge.set(logical, sha); log(`sync item too large ${itemId}`); return 'skip'; }
      if (e?.status === 413 && e.code === 'sync_quota') {
        const limitBytes = Number(e.body?.error?.limitBytes);
        if (Number.isFinite(limitBytes)) setStatus({ limitBytes });
        return 'quota';
      }
      if (e?.status === 400) { log(`sync item skipped ${itemId} (${String(e.message ?? '').slice(0, 120)})`); return 'skip'; }
      throw e;
    }
  }

  function changedPaths(scan) {
    const out = [];
    for (const [logical, entry] of scan) {
      if (heldPath(scan, logical)) continue;
      const rec = local.items[logical];
      const sha = sha256(entry.content);
      if (tooLarge.get(logical) === sha) continue;
      if (!rec || rec.deleted || rec.sha256 !== sha) out.push(logical);
    }
    // 消した印は、運ぶ論理名にだけ上げる（前の版だけが運んでいたものに上げると、前の版の PC がそのファイルを消す）。
    // 読めない秘密情報（held）は消したのではないので上げない
    for (const [logical, rec] of Object.entries(local.items)) {
      if (!scan.has(logical) && !rec.deleted && targets.carried(logical) && !heldPath(scan, logical)) out.push(logical);
    }
    return out;
  }

  async function upload(scan) {
    for (let pass = 0; pass < 3; pass++) {
      let conflicted = false;
      for (const logical of changedPaths(scan)) {
        const entry = scan.get(logical) ?? null;
        if (quota && entry) continue;   // 容量の上限: 新しい中身は上げない（消すのは上げる）
        const r = await uploadOne(logical, entry);
        if (r === 'rekey') return { rekey: true };
        if (r === 'quota') { quota = true; setStatus({ state: 'quota' }); }
        if (r === 'conflict') conflicted = true;
      }
      if (!conflicted) return { rekey: false };
      // 409 rev: 相手の版を受けて競合を解き、勝った手元の版をもう一度上げる
      const before = JSON.stringify(local.items);
      const r = await receive(scan);
      if (r.rekey) return { rekey: true };
      if (JSON.stringify(local.items) === before) await receive(scan, { since: 0 });
    }
    return { rekey: false };
  }

  // ---- 1 回の流れ -----------------------------------------------------------------------------------------

  /** 1 回回す */
  async function runOnce({ full = true, forceNew = false } = {}) {
    const accountUid = uid();
    const stillRunning = () => active && uid() === accountUid;
    await loadLocal();
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!stillRunning()) return;
      const r = await keys.setup({ forceNew });
      if (!stillRunning()) return;
      forceNew = false;
      if (r.state) setStatus({ totalBytes: Number(r.state.totalBytes) || 0, limitBytes: Number(r.state.limitBytes) || 0 });
      if (r.status === 'disabled') { key = null; setStatus({ state: 'disabled', error: null, wait: null, approvals: [] }); return; }
      // 待つ: 自分宛ての鍵を api に聞けた（台帳に載っている）ので、403 host の知らせをまた出せるようにする
      if (r.status === 'waiting_key') {
        key = null; hostLostCalled = false; challengeSince = null;
        setStatus({ state: 'waiting_key', error: null, wait: r.wait ?? null, approvals: [], recoveryAlert: null });
        pollJoin(r.join);
        scheduleStart(r.wait?.kind === 'preparing' ? r.wait.startsAt : null);
        return;
      }
      key = r.key;
      joinSince = null;
      scheduleStart(null);
      if (status.wait) setStatus({ wait: null });
      if (r.changed || local.keyId !== key.keyId) {
        const prev = local.keyId;
        local = { ...emptyState(key.keyId, uid()), sharedTo: local.sharedTo ?? [] };
        if (prev && prev !== key.keyId) local.rejoinedAt = clock.now();
        settingsChangedAt.clear();
        tooLarge.clear();
        await saveLocal();
      }
      if (local.purge) {
        // 前の版から上がってきた PC: サーバーに残る運ばない項目を、作り直しで消した印なしで消す（1 回だけ。
        // 作り直せなかった・鍵を持っていなかったときもやり直さない）。ほかの PC へは keys の carry で鍵が届き、
        // 前の版の PC は手元を消さずに覚えを空にして上げ直す
        delete local.purge;
        await saveLocal();
        forceNew = true;
        continue;
      }
      if (quota && r.state && (Number(r.state.totalBytes) || 0) < (Number(r.state.limitBytes) || 0)) quota = false;
      if (r.v2) {
        // 新しい PC の申し込み: 確認コードを付けて並べる。渡すのは人が承認したときだけ
        const a = await keys.approvals(r.state, key);
        if (!stillRunning()) return;
        // 活動していなかった間に、ほかの PC が始め直しを頼んでいた（D11）: 外された PC と同じく、今の K の署名で止められる
        const rec = r.state?.recovery;
        const alert = rec && rec.requestedBy !== hostId() ? { requestedByName: rec.requestedByName ?? null, requestedAt: rec.requestedAt ?? null, readyAt: rec.readyAt ?? null } : null;
        setStatus({ approvals: a.list, recoveryAlert: alert });
        pollChallenge(a.waiting);
      } else if ((await keys.sharePending(r.state, key)) === 'rekey') continue;
      // 鍵の受け渡しだけの回でも、鍵が替わった（承認された・始め直した）ならそのまま受けて上げる
      if (!full && !r.changed) { setStatus({ state: quota ? 'quota' : (status.state === 'syncing' ? 'syncing' : 'idle'), error: null }); return; }

      setStatus({ state: 'syncing', error: null });
      const scan = await targets.scan();
      if (!stillRunning()) return;
      const hold = scan.secretsHold;
      if (hold?.missing) {
        // 秘密情報の台帳のファイルが無いのに覚えがある: 消したのではなく失った。消した印を上げずに覚えを外し、受け直す
        const lost = Object.entries(local.items).filter(([logical, rec]) => isSecretPath(logical) && !rec.deleted).map(([logical]) => logical);
        for (const logical of lost) delete local.items[logical];
        if (lost.length) { local.secretsBehind = true; log('sync: account secrets ledger missing'); }
      }
      // 値を読めない秘密情報（held）で、まだ受け直していないもの。受けた値を置ける回なら、cursor を 0 から受け直して値を戻す
      const retry = new Set();
      if (hold?.canApply && !hold.heldAll) {
        for (const logical of heldRetried) if (!hold.held.has(logical)) heldRetried.delete(logical);
        for (const logical of hold.held) if (local.items[logical] && !local.items[logical].deleted && !heldRetried.has(logical)) retry.add(logical);
      }
      const restart = Boolean((local.secretsBehind || retry.size) && hold?.canApply && !hold.heldAll);
      try {
        const got = await receive(scan, { restart, retry });
        if (!stillRunning()) return;
        if (got.rekey) { await saveLocal(); continue; }
        if (restart) delete local.secretsBehind;
        for (const logical of retry) heldRetried.add(logical);
        const up = await upload(scan);
        if (!stillRunning()) return;
        if (up.rekey) { await saveLocal(); continue; }
      } finally {
        await saveLocal();
      }
      backoffMs = 0;
      hostLostCalled = false;   // 手元の鍵だけでは台帳に載っているか分からないので、うまく回りきってから戻す
      setStatus({ state: quota ? 'quota' : 'idle', error: null, lastSyncedAt: new Date(clock.now()).toISOString() });
      return;
    }
  }

  /** 同時に 1 本だけ。回っている間に呼ばれたら、終わったあとにもう 1 回（まとめて）回す */
  function run(opts = {}) {
    if (!active) return Promise.resolve();
    if (running) {
      again = { full: Boolean(again?.full || opts.full !== false), forceNew: Boolean(again?.forceNew || opts.forceNew) };
      return running;
    }
    running = (async () => {
      let next = opts;
      let last = null;
      try {
        while (active && next) {
          again = null;
          const opts = next;
          try { last = await exclusive(() => runOnce(opts)) ?? null; }
          catch (e) { last = null; if (active) handleRunError(e); }
          next = again;
        }
      } finally { running = null; }
      return last;
    })();
    return running;
  }

  // ---- いつ回すか -----------------------------------------------------------------------------------------

  function clearTimers() {
    for (const id of [debounceTimer, receiveTimer, shareTimer, retryTimer, pollTimer, startTimer]) if (id) clock.clearTimeout(id);
    debounceTimer = receiveTimer = shareTimer = retryTimer = pollTimer = startTimer = null;
  }
  /** 始め直しの時刻（readyAt）に回す。明けたかは api の応答で知るので、時計がずれていても 10 分ごとの回で追いつく */
  function scheduleStart(at) {
    if (startTimer) { clock.clearTimeout(startTimer); startTimer = null; }
    const ms = Date.parse(at ?? '');
    const delay = ms - clock.now();
    if (!active || !Number.isFinite(delay) || delay <= 0 || delay >= SYNC_RECEIVE_MS) return;
    startTimer = clock.setTimeout(() => { startTimer = null; void run(); }, delay + 1_000);
    startTimer?.unref?.();
  }
  /** 申し込み・承認の途中を短い間隔で見る（鍵の受け渡しだけ。項目は受けない） */
  function schedulePoll(ms) {
    if (!active) return;
    if (pollTimer) clock.clearTimeout(pollTimer);
    pollTimer = clock.setTimeout(() => { pollTimer = null; void run({ full: false }); }, ms);
    pollTimer?.unref?.();
  }
  /** 受け取る側: 申し込んでいる間は 15 分まで 10 秒ごと、その後は 1 分ごと。断られた（denied）・申し込みが無いなら止める */
  function pollJoin(join) {
    if (!join || join.state === 'denied') { joinSince = null; return; }
    joinSince ??= clock.now();
    schedulePoll(clock.now() - joinSince < SYNC_JOIN_FAST_FOR_MS ? SYNC_JOIN_POLL_MS : SYNC_JOIN_SLOW_MS);
  }
  /** 渡す側: nonceH を置いて、明かされるのを待つ間は 3 分まで 5 秒ごと */
  function pollChallenge(waiting) {
    if (!waiting) { challengeSince = null; return; }
    challengeSince ??= clock.now();
    if (clock.now() - challengeSince < SYNC_CHALLENGE_FOR_MS) schedulePoll(SYNC_CHALLENGE_POLL_MS);
  }
  function scheduleRetry(ms) {
    if (!active) return;
    if (retryTimer) clock.clearTimeout(retryTimer);
    retryTimer = clock.setTimeout(() => { retryTimer = null; void run(); }, ms);
    retryTimer?.unref?.();
  }
  function scheduleReceive() {
    if (!active) return;
    receiveTimer = clock.setTimeout(() => { receiveTimer = null; scheduleReceive(); void run(); }, SYNC_RECEIVE_MS);
    receiveTimer?.unref?.();
  }
  function scheduleShare() {
    if (!active) return;
    shareTimer = clock.setTimeout(() => { shareTimer = null; scheduleShare(); void run({ full: false }); }, SYNC_SHARE_MS);
    shareTimer?.unref?.();
  }
  /** 手元の変更: 最初の変更から 5 秒まとめて 1 回回す */
  function changed() {
    if (!active || debounceTimer) return;
    debounceTimer = clock.setTimeout(() => { debounceTimer = null; void run(); }, SYNC_DEBOUNCE_MS);
    debounceTimer?.unref?.();
  }

  function onFsEvent(dir, name) {
    if (name && String(name).split(/[\\/]/).some(skippedName)) return;
    const abs = name ? path.join(dir, String(name)) : null;
    const own = abs ? ownWrites.get(abs) : null;
    if (own && clock.now() - own.at < OWN_WRITE_MS) {
      // 自分で書いた中身と同じなら上げ直さない
      void track(fsp.readFile(abs).then(buf => sha256(buf), () => null).then(sha => {
        if (sha === own.sha) return;
        ownWrites.delete(abs);
        changed();
      }));
      return;
    }
    if (abs) ownWrites.delete(abs);
    changed();
  }

  function watchDir(dir, recursive, name) {
    if (watchers.has(dir)) return;
    let w;
    try {
      w = watch(dir, { recursive, persistent: false }, (_type, filename) => {
        if (name && filename && path.basename(String(filename)) !== name) return;
        onFsEvent(dir, filename);
      });
    } catch (e) {
      if (recursive && e?.code === 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM') { watchTree(dir); return; }
      return;
    }
    w.on?.('error', () => { try { w.close(); } catch {} watchers.delete(dir); });
    watchers.set(dir, w);
  }
  /** 再帰の watch が使えないとき: フォルダーごとに張る（リンクと入れないものの下は張らない） */
  function watchTree(root) {
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      watchDir(dir, false, null);
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch {}
      for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink() && !skippedName(e.name)) stack.push(path.join(dir, e.name));
    }
  }
  function ensureWatchers() {
    for (const { dir, recursive, name } of targets.watchPlan()) {
      let st = null;
      try { st = fs.lstatSync(dir); } catch {}
      if (!st?.isDirectory() || st.isSymbolicLink()) continue;
      watchDir(dir, recursive, name);
    }
  }
  function closeWatchers() {
    for (const w of watchers.values()) { try { w.close(); } catch {} }
    watchers.clear();
  }

  function onSettingsChanged(changedKeys) {
    let any = false;
    for (const k of changedKeys ?? []) {
      if (!targets.hasSetting(k)) continue;
      const own = ownSettings.get(k);
      if (own !== undefined && clock.now() - own < OWN_WRITE_MS) { ownSettings.delete(k); continue; }
      settingsChangedAt.set(`settings/${k}`, clock.now());
      any = true;
    }
    if (any) changed();
  }

  // ---- 外へ出す口 -----------------------------------------------------------------------------------------

  async function start() {
    if (active) return run();
    active = true;
    ensureWatchers();
    unsubscribe = settingsEvents?.subscribe?.(onSettingsChanged) ?? null;
    unsubscribeSecrets = secretsEvents?.subscribe?.(() => changed()) ?? null;
    scheduleReceive();
    scheduleShare();
    const done = run();
    void done.then(() => ensureWatchers());
    return done;
  }

  /** 回すのをやめる（タイマー・watch・設定の配信を外す） */
  function halt() {
    active = false;
    clearTimers();
    closeWatchers();
    try { unsubscribe?.(); } catch {}
    try { unsubscribeSecrets?.(); } catch {}
    unsubscribe = unsubscribeSecrets = null;
    key = null;
  }

  /** 止める。reason（not_plus・account_disabled）があれば stopped（アカウントの停止。誤りではない）、無ければ off */
  function stop({ reason = null } = {}) {
    halt();
    quota = false;
    joinSince = challengeSince = null;
    setStatus({ state: reason ? 'stopped' : 'off', error: reason, wait: null, approvals: [] });
  }

  /**
   * 鍵の受け渡しの操作（v2）。回と重ねずに通し、終わったら鍵の受け渡しだけを見直す。
   * fn は keys の関数（approve・deny・acceptRestart・recoveryStop）
   */
  async function keyAction(fn) {
    const out = await exclusive(fn);
    if (active) await run({ full: Boolean(out?.done) });
    return { ...out, status: { ...status } };
  }

  /** 別のアカウントで同期を始める前: 止めて、手元の覚えを捨てる（次のアカウントで最初から）。サインアウトでは呼ばない */
  async function forget() {
    stop();
    await exclusive(async () => {
      local = emptyState(null, uid());
      await saveLocal().catch(() => {});
    });
  }

  return {
    start, stop, run, forget, changed, noteShared,
    /** 新しい PC に鍵を渡す（人が確認コードを見比べて承認した） */
    approve: (target, code) => keyAction(() => keys.approve(target, code)),
    /** 渡さない */
    deny: target => keyAction(() => keys.deny(target)),
    /** ほかの PC で始め直された同期に加わると人が選んだ（「{name} と同期する」）。この後は承認の窓を通して受け取る */
    acceptRestart: keyId => keyAction(() => keys.acceptRestart(keyId)),
    /** 状態に足す（回の外で分かったこと。外された PC の回復の見張りなど） */
    note: patch => setStatus(patch),
    status: () => ({ ...status }),
    stateFile,
    /** 試験用: 今張っている watch の場所 */
    watching: () => [...watchers.keys()],
    /** 試験用: 回っている回（タイマーから始まった回を含む）と、回の外の続きが終わるまで待つ */
    async idle() {
      while (running || background.size) {
        await running?.catch(() => {});
        await Promise.allSettled([...background]);
      }
    },
  };
}
