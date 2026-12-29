// 外部 MCP の秘密（OAuth のトークン・クライアントシークレット・bearer・ヘッダー値・stdio の env 値）の置き場。
//
// 暗号化は Electron の safeStorage に任せる。ただし safeStorage は main プロセスでしか使えず、
// このサーバーは utilityProcess（desktop/main.cjs → desktop/server.cjs → core/server.mjs）で動くので、
// parentPort で main に encrypt / decrypt を頼む（相手は desktop/secret-bridge.cjs）。
// Electron が無い（npm start）・Linux で basic_text しか無い、など暗号化できないときは
// 権限 0600 の平文で置き、status().encrypted を false にして UI / API から分かるようにする。
//
// 書き込みは一時ファイル＋rename。同じプロセスの中は直列にし、プロセスをまたいでは <file>.lock で排他する
// （開発版と配布版の Pleiad が同じデータ置き場を見ることがある）。
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { t } from './i18n.mjs';
import { getMainPort } from './main-port.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * `lockPath` を排他して fn を走らせる。`open(..., 'wx')` で作れた者が持ち主。
 * 持ち主が落ちて残ったロックは staleMs を過ぎたら壊してよいものとみなす。
 */
export async function withFileLock(lockPath, fn, { timeoutMs = 5000, staleMs = 30000, intervalMs = 25 } = {}) {
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  let handle;
  for (;;) {
    try { handle = await fs.open(lockPath, 'wx', 0o600); break; }
    catch (e) {
      // Windows では、ウイルス対策や直前の読み書きがロックを掴んでいる間だけ、既に持ち主が居るときの
      // EEXIST ではなく EPERM/EACCES/EBUSY が返る（writeFile の rename と同じ事情）。
      // どちらも「今は取れない」であって「取れない」ではないので、同じように待って取り直す。
      // 権限そのものが無いときもここへ来るが、その場合は待っても取れず deadline で止まる。
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      const stat = await fs.stat(lockPath).catch(() => null);
      // 壊せなかったときは次の待ちへ回す。掴まれている間は rm も同じ理由で失敗する
      if (stat && Date.now() - stat.mtimeMs > staleMs && await fs.rm(lockPath, { force: true }).then(() => true, () => false)) continue;
      if (Date.now() > deadline) throw Object.assign(new Error(t('secrets.busy')), { cause: e });
      await sleep(intervalMs);
    }
  }
  try {
    await handle.writeFile(`${process.pid}\n`).catch(() => {});
    return await fn();
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(lockPath, { force: true }).catch(() => {});
  }
}

/** 暗号化できないときの置き方。値はそのまま（ファイル権限 0600 だけで守る） */
export const plainCipher = {
  async status() { return { encrypted: false, backend: 'none', cause: 'noElectron', reason: t('secrets.plainReason') }; },
  async encrypt() { throw new Error('encryption unavailable'); },
  async decrypt() { throw new Error('encryption unavailable'); },
};

/**
 * main プロセスに safeStorage を頼む暗号器。port は main への口（core/main-port.mjs。parentPort と同じ形の物でもよい）。
 * main 側は { type:'secret', id, op, value } を受けて { type:'secret', id, ok, value | error } を返す。
 * 名前付きパイプの口（core/main-link.mjs）で main がまだつながっていない間は、依頼を送らずに 'connect' まで待つ（上限 connectWaitMs。
 * 応答の待ち timeoutMs はつながって送ってから数える）。
 * 切れても次の main が付け直す口（resumable）では、main が居ない間の扱いを持つ（docs/specs/desktop.md）:
 *   - 送ったのに答えが来ないまま切れた依頼は、つながるまで待つ依頼に戻す（暗号化・復号は何度頼んでも同じ。上限は最初に待ち始めた時から数える）
 *   - 復号した値はメモリに持ち続け（上限 cacheMax 件）、同じ秘密の 2 回目からは main に頼まない。暗号化した値も同じ組を覚える
 * どちらの口でも、答えが来ないまま待ちの上限を過ぎた依頼は SECRET_LOCKED（pending: true）で失敗にし、失敗を覚えない。
 * macOS で main がキーチェーンの確認に答えを待っている間は、main が止まって何も返せない。それを「暗号化できない」と取り違えて
 * 平文で書き始めたり、その起動のあいだ復号できないままにしたりしない。次の依頼で聞き直す。
 * 上限を過ぎた後に答えが届いたら（確認に答えた）、onAvailable の待ち手に知らせる。秘密を読めずに止まった処理は、そこで読み直す。
 */
export function parentPortCipher(port, { timeoutMs = 10000, connectWaitMs = 5 * 60_000, resumable = port.resumable === true, cacheMax = 500 } = {}) {
  const waiting = new Map();   // id -> { resolve, reject, message, timer（答えの待ち）, waitTimer（つながるまでの待ち）, deadline, sent }
  const instance = crypto.randomUUID(); // 同じ parentPort を使う別の秘密ストアの応答と混ざらない
  const plain = new Map();     // 暗号文 -> 平文（resumable のときだけ使う）
  let seq = 0, known = null, asking = null;
  const late = new Map();      // 上限を過ぎた依頼の id -> op。遅れて届いた答えで、main が戻ったと分かる
  const available = new Set(); // onAvailable の待ち手
  let missed = false;          // 答えを得られずに失敗を返した。次に答えが届いたら待ち手に知らせる
  const pendingError = () => Object.assign(new Error(t('secrets.noResponse')), { code: 'SECRET_LOCKED', pending: true });
  const toState = s => ({ encrypted: Boolean(s?.available), backend: s?.backend ?? 'unknown', ...(s?.available ? {} : { reason: s?.reason, ...(s?.cause ? { cause: s.cause } : {}) }) });
  const recovered = () => {
    if (!missed) return;
    missed = false;
    for (const fn of [...available]) { try { fn(); } catch { /* 待ち手の失敗は他に響かせない */ } }
  };
  const remember = (cipherText, value) => {
    if (!resumable) return;
    plain.delete(cipherText);
    plain.set(cipherText, value);
    if (plain.size > cacheMax) plain.delete(plain.keys().next().value);
  };
  const fail = (id, entry) => {
    waiting.delete(id); clearTimeout(entry.timer); clearTimeout(entry.waitTimer);
    if (entry.sent) {
      late.set(id, entry.message.op);
      if (late.size > 100) late.delete(late.keys().next().value);
    }
    missed = true;
    entry.reject(pendingError());
  };
  port.on('message', event => {
    const data = event?.data ?? event;
    if (data?.type !== 'secret') return;
    if (late.has(data.id)) {
      const op = late.get(data.id);
      late.delete(data.id);
      if (op === 'status' && data.ok) known ??= toState(data.value);
      recovered();
      return;
    }
    if (!waiting.has(data.id)) return;
    const entry = waiting.get(data.id);
    waiting.delete(data.id); clearTimeout(entry.timer); clearTimeout(entry.waitTimer);
    if (data.ok) entry.resolve(data.value);
    else {
      const error = new Error(data.error || t('secrets.cryptoFailed'));
      if (entry.message.op === 'decrypt') error.code = 'SECRET_UNDECRYPTABLE';
      entry.reject(error);
    }
    recovered();
  });
  // 口が false を返すのは、つながっていないとき（parentPort は何も返さず、いつも送れる）
  const send = (id, entry) => {
    if (port.postMessage(entry.message) === false) return false;
    clearTimeout(entry.waitTimer); entry.waitTimer = null;
    entry.sent = true;
    entry.timer = setTimeout(() => fail(id, entry), timeoutMs);
    return true;
  };
  // 待っている依頼を送る（つながったとき）。切れていた間に待ち始めた分も、送ったのに切れた分も同じ
  const flush = () => { for (const [id, entry] of [...waiting]) if (!entry.sent) send(id, entry); };
  const requeue = () => {
    for (const [id, entry] of [...waiting]) {
      if (!entry.sent) continue;
      clearTimeout(entry.timer); entry.timer = null; entry.sent = false;
      entry.waitTimer = setTimeout(() => fail(id, entry), Math.max(0, entry.deadline - Date.now()));
    }
  };
  port.on('connect', flush);
  if (resumable) port.on('disconnect', requeue);
  const request = (op, value) => new Promise((resolve, reject) => {
    const id = `${instance}:s${++seq}`;
    const entry = { resolve, reject, message: { type: 'secret', id, op, ...(value === undefined ? {} : { value }) }, timer: null, waitTimer: null, deadline: Date.now() + connectWaitMs, sent: false };
    waiting.set(id, entry);
    if (send(id, entry)) return;
    entry.waitTimer = setTimeout(() => fail(id, entry), connectWaitMs);
  });
  return {
    async status() {
      // 暗号化の可否は起動中に変わらないので、答えは覚える。答えを得られなかったのは「今 main が答えられない」なので覚えず、投げる
      // 既定の理由の文は、言語が途中で変わってもよいよう返すたびに引く
      if (!known) {
        const probe = asking ??= request('status').then(toState).then(state => { known ??= state; recovered(); return state; }).finally(() => { asking = null; });
        // 一度答えを得られなかった後は、問い合わせを裏で 1 本だけ走らせ、待たずに「応答待ち」で返す
        // （秘密を読むたびに上限まで待つと、状態の取得が何十秒も止まり、画面のスイッチが押せないままになる）
        if (missed) { probe.catch(() => {}); throw pendingError(); }
        await probe;
      }
      const state = known;
      return state.encrypted ? state : { ...state, reason: state.reason ?? t('secrets.osUnavailable') };
    },
    /** 答えを得られずに失敗を返した後、main が答えたら fn を呼ぶ。外す関数を返す */
    onAvailable(fn) {
      available.add(fn);
      return () => available.delete(fn);
    },
    async encrypt(value) {
      const sealed = await request('encrypt', value);
      remember(sealed, value);
      return sealed;
    },
    async decrypt(value) {
      if (resumable && plain.has(value)) return plain.get(value);
      const opened = await request('decrypt', value);
      remember(value, opened);
      return opened;
    },
  };
}

/** 起動の形に合う暗号器。main の下（utilityProcess）なら main に頼み、そうでなければ平文 */
export function defaultCipher({ mainPort = getMainPort() } = {}) {
  return mainPort.hosted ? parentPortCipher(mainPort) : plainCipher;
}

/**
 * 秘密の key-value ストア。値は JSON にしてから 1 件ずつ暗号化する。
 * 形式: { version: 1, entries: { <key>: { enc: 'safeStorage' | 'plain', data: string, at } } }
 */
export function createSecretStore({ file, cipher = plainCipher, onWrite = () => {}, readFile: readText = path => fs.readFile(path, 'utf8') }) {
  let queue = Promise.resolve();
  const lock = `${file}.lock`;
  async function readFile() {
    try {
      const raw = JSON.parse(await readText(file));
      if (raw?.version !== 1 || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) throw new Error('bad');
      return raw;
    } catch (e) {
      if (e.code === 'ENOENT') return { version: 1, entries: {} };
      // 壊れたファイルを黙って空で上書きしない（トークンを失うより、止まって知らせる方がよい）
      throw Object.assign(new Error(t('secrets.fileBroken')), { code: 'SECRET_FILE_BROKEN' });
    }
  }
  async function writeFile(data) {
    onWrite();   // 台帳の保存に失敗しても、置き換え前の値を再利用させない
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fs.chmod(tmp, 0o600).catch(() => {});
      // Windows では、ウイルス対策や直前の読み取りがファイルを掴んでいる間だけ rename が EPERM/EBUSY になる。
      // ロックは取れているので書き手どうしの競合ではなく、短く待てば通る。
      for (let attempt = 0; ; attempt++) {
        try { await fs.rename(tmp, file); break; }
        catch (e) {
          if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
          await new Promise(done => setTimeout(done, 20 * (attempt + 1)));
        }
      }
    } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
  }
  async function open(entry) {
    if (!entry) return undefined;
    if (entry.enc === 'plain') return JSON.parse(entry.data);
    if (entry.enc === 'safeStorage') {
      const state = await cipher.status();
      if (!state.encrypted) throw Object.assign(new Error(t('secrets.locked')), { code: 'SECRET_LOCKED' });
      return JSON.parse(await cipher.decrypt(entry.data));
    }
    throw new Error(t('secrets.unknownFormat'));
  }
  async function seal(value, previous) {
    const text = JSON.stringify(value);
    const state = await cipher.status();
    if (state.encrypted) return { enc: 'safeStorage', data: await cipher.encrypt(text), at: new Date().toISOString() };
    if (previous?.enc === 'safeStorage') throw Object.assign(new Error(t('secrets.locked')), { code: 'SECRET_LOCKED' });
    return { enc: 'plain', data: text, at: new Date().toISOString() };
  }
  function serial(fn) {
    const run = queue.catch(() => {}).then(fn);
    queue = run;
    return run;
  }
  // 置き換えと削除には古い値の復号が要らない。
  function write(key, fn, readPrevious = false) {
    return serial(() => withFileLock(lock, async () => {
      const data = await readFile();
      const before = readPrevious ? structuredClone(await open(data.entries[key])) : undefined;
      const after = await fn(before);
      if (after === undefined) {
        if (!Object.hasOwn(data.entries, key)) return;
        delete data.entries[key];
      } else data.entries[key] = await seal(after, data.entries[key]);
      await writeFile(data);
      return after;
    }));
  }
  return {
    file,
    async status() {
      // main が答えを返せない間（キーチェーンの確認を待っているなど）は、その理由を出す。可否が分からないので encrypted は false
      const state = await cipher.status().catch(e => {
        if (!e?.pending) throw e;
        return { encrypted: false, backend: 'unknown', cause: 'pending', reason: e.message, pending: true };
      });
      const data = await readFile().catch(() => ({ entries: {} }));
      const plain = Object.values(data.entries).filter(e => e?.enc === 'plain').length;
      return { encrypted: state.encrypted, backend: state.backend, ...(state.reason ? { reason: state.reason } : {}), ...(state.cause ? { cause: state.cause } : {}), ...(state.pending ? { pending: true } : {}), file, plainEntries: plain };
    },
    async get(key) {
      await queue.catch(() => {});
      return open((await readFile()).entries[key]);
    },
    // 1 回の読みで指定された項目だけを復号する。読み出し失敗は使う側で項目ごとに扱う。
    async snapshot() {
      await queue.catch(() => {});
      const { entries } = await readFile();
      return key => open(entries[key]);
    },
    async keys(prefix = '') {
      await queue.catch(() => {});
      return Object.keys((await readFile()).entries).filter(k => k.startsWith(prefix));
    },
    /** 読んで・変えて・書くを 1 回の排他の中でやる。fn が undefined を返したら消す */
    update(key, fn) { return write(key, fn, true); },
    set(key, value) { return write(key, () => value); },
    delete(key) { return write(key, () => undefined); },
    /**
     * 平文で残っている項目を暗号化し直す。暗号化できる起動になったとき（npm start で作った後に Pleiad デスクトップで開いた、
     * Linux で鍵束が使えるようになった、など）に起動時に 1 回呼ぶ。暗号化できない起動では何もしない。
     * 暗号化済みの項目は触らない（逆向き＝平文へ戻すことはしない）。戻り値は書き直した件数
     */
    migrate() {
      return serial(() => withFileLock(lock, async () => {
        // 応答待ち（pending）も「今は暗号化できない」と同じく何もしない。答えが届いたら呼び直す（core/server.mjs の onAvailable）
        const state = await cipher.status().catch(e => { if (e?.pending) return null; throw e; });
        if (!state?.encrypted) return 0;
        const data = await readFile();
        const plain = Object.entries(data.entries).filter(([, e]) => e?.enc === 'plain');
        if (!plain.length) return 0;
        for (const [key, entry] of plain) data.entries[key] = { ...(await seal(JSON.parse(entry.data))), at: entry.at };
        await writeFile(data);
        return plain.length;
      }));
    },
    /**
     * prefix の付いた項目を別の prefix へ移す（MCP の登録名を変えたとき）。中身は復号せずにそのまま移すので、
     * この起動で復号できない（暗号化済みを npm start で開いた）項目も失わない。移し先の古い項目は消す
     */
    move(fromPrefix, toPrefix) {
      return serial(() => withFileLock(lock, async () => {
        const data = await readFile();
        for (const k of Object.keys(data.entries)) if (k.startsWith(toPrefix)) delete data.entries[k];
        let moved = 0;
        for (const [k, entry] of Object.entries(data.entries)) {
          if (!k.startsWith(fromPrefix)) continue;
          delete data.entries[k];
          data.entries[toPrefix + k.slice(fromPrefix.length)] = entry;
          moved++;
        }
        await writeFile(data);
        return moved;
      }));
    },
    /** prefix で始まるものをまとめて消す（MCP の登録を消したとき） */
    deletePrefix(prefix) {
      return serial(() => withFileLock(lock, async () => {
        const data = await readFile();
        for (const k of Object.keys(data.entries)) if (k.startsWith(prefix)) delete data.entries[k];
        await writeFile(data);
      }));
    },
  };
}
