import path from 'node:path';
import { hash } from './context-runtime.mjs';
import { t } from './i18n.mjs';
import { isBootEnvName } from './boot-env.mjs';

const WARM_IDLE_MS = 10 * 60_000;
const CACHE_LIMIT = 128;
export { WARM_IDLE_MS };

const ENV_REF = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * 定義が参照している環境変数の名前（${env:…}・env_vars・env_http_headers・bearer_token_env_var）。
 * 起動ごとに変わる起動用の変数（core/boot-env.mjs）は外す（その値を変えても MCP を起こし直さない）
 */
function referencedEnvNames(definition) {
  const names = new Set();
  const scan = value => {
    if (typeof value !== 'string') return;
    for (const match of value.matchAll(ENV_REF)) names.add(match[1]);
  };
  for (const value of [definition?.command, definition?.url, definition?.baseUrl, definition?.cwd, ...(Array.isArray(definition?.args) ? definition.args : [])]) scan(value);
  for (const value of Object.values(definition?.env ?? {})) scan(value);
  for (const value of Object.values(definition?.headers ?? definition?.http_headers ?? {})) scan(value);
  for (const name of Object.values(definition?.env_http_headers ?? {})) if (typeof name === 'string') names.add(name);
  for (const name of definition?.env_vars ?? []) if (typeof name === 'string') names.add(name);
  if (typeof definition?.bearer_token_env_var === 'string') names.add(definition.bearer_token_env_var);
  return [...names].filter(name => !isBootEnvName(name)).sort();
}

/** 鍵に入れる env: 参照先の値だけ（起動ごとに変わる値と、定義が参照していない値を除く） */
function envKeyOf(definition, config) {
  const env = config?.env && typeof config.env === 'object' ? config.env : {};
  return Object.fromEntries(referencedEnvNames(definition).map(name => [name, env[name] ?? null]));
}

const DOT_PATH = /^\.{1,2}(?:[\\/]|$)/;
const RELATIVE_FILE = /\.(?:[cm]?js|ts|py|json|toml|ya?ml)$/i;

/**
 * 起動の仕方が作業フォルダーを指すか（相対の cwd・コマンド・引数・env の値）。
 * 同じ定義でもフォルダーごとに別のプログラムや設定を読むので、一覧の写しを他のフォルダーと貸し借りしない
 */
function pointsAtFolder(definition, config) {
  if (typeof definition?.cwd === 'string' && !path.isAbsolute(definition.cwd)) return true;
  if (/[\\/]/.test(config.command) && !path.isAbsolute(config.command)) return true;
  if (Object.values(definition?.env ?? {}).some(value => typeof value === 'string' && DOT_PATH.test(value))) return true;
  return (config.args ?? []).some(arg => {
    // オプションは = の後ろだけを見る
    const value = typeof arg !== 'string' ? '' : arg.startsWith('-') ? arg.slice(arg.indexOf('=') + 1 || arg.length) : arg;
    return DOT_PATH.test(value) || (RELATIVE_FILE.test(value) && !path.isAbsolute(value) && !value.includes('://'));
  });
}

const catalogFields = ({ tools, caps, resources, prompts }) => ({
  tools, caps, ...(resources && { resources }), ...(prompts && { prompts }),
});
/** フォルダーで一覧が変わると分かった写しは貸さない */
const borrowable = snapshot => snapshot?.varies ? undefined : snapshot;

// 接続と一覧だけを共有する。認可・ターンの有効性は利用側の binding が持つ。
// snapshots（core/mcp-tool-cache.mjs）があるとき、一覧の写しはデータ置き場にも残す。写しのある MCP は
// ツールを snapshot で広告したまま standby にし、最初の呼び出し（wake）でプロセスを起こす（遅延起動）。
//
// 鍵は 2 つ。プロセス（接続）の鍵は作業フォルダーを含み、フォルダーの違う会話はプロセスを共有しない。
// 一覧の写しは、このフォルダーの行（プロセスの鍵）が無ければ、フォルダーを含まない共有の行（stdio だけ）を借りる。
// 借りた一覧は、起きた時にそのフォルダーの本当の一覧へ差し替える。同じ版のまま違っていたら、共有の行に varies を付けて以後は貸さない。
// どちらの鍵にも定義と参照先の値が入るので、定義を変えた後に古い行は引かれない（行は消さず、上限で回収する）。
export function createContextConnections({ connect, idleMs = WARM_IDLE_MS, snapshots = null } = {}) {
  const entries = new Map(), all = new Set(), cache = new Map();
  let disposed = false;
  // 鍵には、定義と、定義が参照している env の値だけを入れる（サーバーの起動ごとに変わる値が入らないように。
  // 利用者が変えうる秘密・変数（${env:…} の参照先）を変えたら、同じ MCP でも別の鍵にして起こし直す）
  const keyFor = (item, config) => `${item.id}:${hash([item.definition, { ...config, env: envKeyOf(item.definition, config), fetch: undefined }])}`;
  /** 共有の行の鍵。HTTP はプロセスの鍵にフォルダーが入らないので要らない */
  const sharedKeyFor = (item, config) => config.type !== 'stdio' || pointsAtFolder(item.definition, config) ? null
    : `${item.id}:*:${hash([item.definition, { ...config, cwd: item.definition.cwd ?? null, env: envKeyOf(item.definition, config), fetch: undefined }])}`;
  const snapshotGet = key => {
    let snapshot = cache.get(key);
    if (snapshot === undefined && snapshots) {
      snapshot = snapshots.get(key);
      if (snapshot !== undefined) { cache.set(key, snapshot); }
    }
    return snapshot;
  };
  const forget = key => { cache.delete(key); snapshots?.delete(key); };
  function remember(key, serverId, snapshot) {
    if (disposed) return;
    cache.delete(key);
    cache.set(key, snapshot);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
    snapshots?.put(key, serverId, snapshot);
  }
  /** この接続が使う写し。このフォルダーの行、無ければ借りられる共有の行 */
  const catalogOf = (key, sharedKey) => snapshotGet(key) ?? (sharedKey ? borrowable(snapshotGet(sharedKey)) : undefined);
  /**
   * 共有の行を更新する。呼ぶのは起こしたプロセスの最初の一覧だけ（使い始めた後の一覧は、その接続の状態でありうる）。
   * 版が同じで別のフォルダーの一覧と違えば varies。版が変わったら、新しい一覧で覚え直す
   */
  function share(entry, snapshot, version) {
    const { tools, caps } = snapshot;
    if (!entry.sharedKey) return;
    const previous = snapshotGet(entry.sharedKey);
    const sameVersion = previous !== undefined && previous.version === version;
    if (sameVersion && previous.varies) return;
    // 両方で覚えた一覧だけ比較する。0 件も含む。
    const varies = sameVersion && previous.from !== entry.key && (
      hash([previous.tools, previous.caps]) !== hash([tools, caps]) ||
      ['resources', 'prompts'].some(kind => previous[kind] && snapshot[kind] && hash(previous[kind]) !== hash(snapshot[kind]))
    );
    // 0 件の一覧は貸さない。ただし貸している一覧と違えば、varies は付ける
    if (!varies && !tools.length) return;
    remember(entry.sharedKey, entry.id, varies ? { varies: true, version } : { ...catalogFields(snapshot), version, from: entry.key });
  }
  function close(entry) {
    if (entry.closing) return entry.closing;
    clearTimeout(entry.timer);
    if (entries.get(entry.key) === entry) entries.delete(entry.key);
    entry.retired = true;
    // 起きていない（standby）ままの回収は、接続も client も無いので map から外すだけ
    if (!entry.started) { all.delete(entry); return entry.closing = Promise.resolve(); }
    // connect が終わる前に dispose/abort されても、後から生まれた client を回収する。
    // exit イベントでも stdin を同期的に閉じ始める。通常の終了経路は完了まで await する。
    // 口が先に切れた（保持役の親の入れ替わりなど）と、SDK の client は transport を手放していて client.close() は transport を閉じない。
    // 子の持ち主は entry なので、transport を直接も閉じる（閉じ済みなら何もしない）。さもないと子が保持役に残り続ける
    const stopped = entry.client ? Promise.all([entry.client.close().catch(() => {}), Promise.resolve(entry.transport?.close?.()).catch(() => {})]) : undefined;
    return entry.closing = entry.started.then(async result => {
      await (stopped ?? result.client?.close().catch(() => {}));
    }).finally(() => { all.delete(entry); });
  }
  function retire(entry) {
    entry.retired = true;
    clearTimeout(entry.timer);
    if (entries.get(entry.key) === entry) entries.delete(entry.key);
    if (!entry.users.size) return close(entry);
  }
  function release(entry, user, discard = false) {
    entry.users.delete(user);
    if (discard) retire(entry);
    if (entry.users.size) return;
    if (disposed || entry.retired) return close(entry);
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { void close(entry); }, idleMs);
    entry.timer.unref();
  }
  async function waitForUser(promise, entry, user) {
    const signal = user.controller.signal;
    let abort;
    const cancelled = new Promise((_, reject) => {
      abort = () => { void Promise.resolve(release(entry, user, true)).catch(() => {}); reject(new Error(t('context.bridge.aborted'))); };
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
    try { return await Promise.race([promise, cancelled]); }
    finally { signal.removeEventListener('abort', abort); }
  }
  /** 実際に接続を始める（1 回だけ。同じ entry の呼び出しは同じ started にぶら下がる） */
  function start(entry) {
    if (entry.started) return entry.started;
    entry.standby = false;
    // cached は広告した写し（standby）を優先する。起きた後の取り直しが本当の一覧と比べて、違えば利用者の一覧を差し替える
    entry.started = connect(entry.item, { key: entry.key, name: entry.item.name, resolved: entry.resolved, cached: entry.snapshot ?? catalogOf(entry.key, entry.sharedKey), held: entry.held,
      onClient: (client, transport) => { entry.client = client; entry.transport = transport; } }).then(result => {
      entry.result = result;
      // standby の行を持つ全利用者へ、起きた（または失敗した）ことを知らせる
      for (const user of entry.users) { try { user.mcpStarted?.(entry, result); } catch { /* 画面の更新の失敗で接続は止めない */ } }
      if (result.status !== 'connected') { retire(entry); return result; }
      entry.refresh = async () => {
        if (entry.refreshing) return entry.refreshing;
        entry.refreshing = result.list().then(async snapshot => {
          if (entries.get(entry.key) === entry) {
            // result.cached: 写しで起こしたプロセスの、最初の一覧
            if (result.cached && !entry.held) share(entry, snapshot, result.version);
            remember(entry.key, entry.id, snapshot);
          }
          const changed = hash([result.tools, result.caps]) !== hash([snapshot.tools, snapshot.caps]);
          Object.assign(result, snapshot, { cached: false });
          entry.stale = false;
          if (changed) await Promise.allSettled([...entry.users].map(b => b.refresh?.()));
          return snapshot;
        }).catch(e => {
          // 消すのはこのフォルダーの行だけ。このフォルダーの失敗で、他のフォルダーに貸す写しは消さない
          if (entries.get(entry.key) === entry) forget(entry.key);
          entry.stale = true; throw e;
        }).finally(() => { entry.refreshing = null; });
        return entry.refreshing;
      };
      // 写しで起こした分は、ここでは覚えない（借りた一覧を、このフォルダーの一覧として残さない）
      if (entries.get(entry.key) === entry && !result.cached) {
        if (!entry.held) share(entry, result, result.version);
        remember(entry.key, entry.id, catalogFields(result));
      }
      return result;
    });
    return entry.started;
  }
  /** 一覧の写し（遅延起動の判定。永続化されたものだけ＝プロセスをまたいで残る写し。無ければ従来どおり接続して覚える） */
  const snapshotFor = (item, config) => {
    const sharedKey = sharedKeyFor(item, config);
    return snapshots?.get(keyFor(item, config)) ?? (sharedKey ? borrowable(snapshots?.get(sharedKey)) : undefined);
  };
  async function acquire(item, resolved, user, restarted, { lazy = false, heldFor = null } = {}) {
    if (disposed) throw new Error(t('context.bridge.aborted'));
    const key = keyFor(item, resolved.config);
    // 変更前の stdio がポート等を持つ場合もあるため、新しい接続の前に退役させる。
    await Promise.allSettled([...entries.values()].filter(e => e.id === item.id && e.cwd === user.runtime.policy.cwd && e.key !== key).map(retire));
    if (user.closed || disposed) throw new Error(t('context.bridge.aborted'));
    let entry = entries.get(key);
    if (restarted && entry) { await retire(entry); entry = null; }
    if (user.closed || disposed) throw new Error(t('context.bridge.aborted'));
    const reused = !!entry;
    if (!entry) {
      // 前のサーバーが保持役に残した子。あれば起こさずにそれへ付く（standby にもしない）
      const held = heldFor?.(key) ?? null, sharedKey = sharedKeyFor(item, resolved.config);
      entry = { key, sharedKey, id: item.id, cwd: user.runtime.policy.cwd, users: new Set(), retired: false, item, resolved, held,
        standby: !held && lazy && !!snapshotFor(item, resolved.config), snapshot: lazy ? catalogOf(key, sharedKey) : undefined };
      entries.set(key, entry); all.add(entry);
      if (!entry.standby) start(entry);
    } else if (entry.standby && !lazy) start(entry);   // standby のまま残っている entry を起こす（呼び出し駆動・一覧を持たない再接続）
    entry.users.add(user);
    clearTimeout(entry.timer);
    // standby: 一覧の写しだけを持つ lease をすぐ返す。プロセスは最初の呼び出し（wake）まで起こさない
    if (lazy && entry.standby) {
      const lease = { entry, result: { status: 'standby', ...catalogFields(entry.snapshot), snapshot: true }, release: discard => release(lease.entry, user, discard) };
      if (user.closed || disposed) { await lease.release(true); throw new Error(t('context.bridge.aborted')); }
      return lease;
    }
    let result;
    try { result = await waitForUser(entry.started, entry, user); }
    catch (e) { await release(entry, user, true); throw e; }
    if (reused && result.status === 'connected') {
      try {
        // SDK の ping(options) は軽い往復だけ。重なったターンの検査はまとめる。
        entry.check ??= result.client.ping({ timeout: Math.min(3000, resolved.config.timeout) }).finally(() => { entry.check = null; });
        await waitForUser(entry.check, entry, user);
      } catch {
        await release(entry, user, true);
        if (user.closed || disposed) throw new Error(t('context.bridge.aborted'));
        return acquire(item, resolved, user, false, { lazy });
      }
    }
    const lease = { entry, result, held: Boolean(entry.held), release: discard => release(lease.entry, user, discard) };
    if (user.closed || disposed) { await lease.release(true); throw new Error(t('context.bridge.aborted')); }
    // キャッシュがあれば一覧を待たずに返す。更新失敗は次の利用時に再度試す。
    if ((result.cached || entry.stale) && !entry.background) entry.background = entry.refresh().catch(() => {}).finally(() => { entry.background = null; });
    return lease;
  }
  /**
   * standby の entry を起こす（最初の呼び出し・resources/prompts の要求で呼ぶ）。
   * 退役済みなら同じキーで取り直す（新しい接続）。lease.entry は差し替え、失敗時も一覧の写しは残す。
   */
  async function wake(lease, user) {
    let entry = lease.entry;
    if (entry.retired) {
      const next = await acquire(entry.item, entry.resolved, user, false, { lazy: false });
      // 退役した古い側を放す（起動の失敗を呼び出しのたびにやり直しても、古い entry を溜めない）。release は今の entry を放す
      void Promise.resolve(release(entry, user)).catch(() => {});
      lease.entry = next.entry;
      if (next.result.status === 'connected') lease.result = next.result;
      return { entry: next.entry, result: next.result };
    }
    if (entry.standby) start(entry);
    const result = await waitForUser(entry.started, entry, user);
    if (result.status === 'connected') lease.result = result;
    // 写しで応えていた分は、起きた一覧を裏で取り直す（古い広告を差し替える）
    if (result.status === 'connected' && (result.cached || entry.stale) && !entry.background) entry.background = entry.refresh().catch(() => {}).finally(() => { entry.background = null; });
    return { entry, result };
  }
  /**
   * 条件に合う接続を畳む（worktree を消す前に、その中を cwd にする MCP の回収に使う）。
   * 畳まれた分は次の利用（acquire・wake）で取り直して起き直る。畳んだ数を返す
   */
  function closeWhere(match) {
    const closing = [];
    for (const entry of all) if (match(entry)) closing.push(close(entry));
    return Promise.allSettled(closing).then(() => closing.length);
  }
  /** この場所の設定から外れた接続を畳む。一覧の写しは消さない（他のフォルダーの会話の行と見分けられないため） */
  function prune(keys, cwd) {
    for (const entry of entries.values()) if (entry.cwd === cwd && !keys.has(entry.key)) retire(entry);
  }
  function dispose() {
    disposed = true;
    cache.clear();
    return Promise.allSettled([...all].map(close));
  }
  return { acquire, wake, keyFor, snapshotFor, closeWhere, prune, dispose };
}
