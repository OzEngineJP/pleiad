// ほかのホスト（別の PC・クラウド）のエージェントの一覧・既定のエージェント・ログインの状態を、ホストごとに持つ（DOM を触らない。
// tests/unit/remote-composer-host.mjs から直接呼ぶ）。
// 入力欄はメインのホスト（開いている会話のホスト・新しい会話の欄で選んだホスト）のエージェントとモデルを出す。手元の一覧（app.state.backends）は
// 手元のホストのもので、ほかのホストには入っていないエージェントもある（そのまま出すと、そのホストに無いエージェントで会話を作ってしまう）。
import { isHostId, isOwnHost } from './host-ref.mjs';
import { createRowKit } from './agent-row-core.mjs';

/** 読めなかったホストを読み直すまでの間（描き直しのたびに問い合わせを重ねない） */
const HOST_AGENTS_RETRY_MS = 30_000;

/** 使えるエージェントから、既定を選ぶ。prefs の既定があればそれ、無ければ先頭。無ければ null */
export function pickHostBackend(list, preferred) {
  const available = (Array.isArray(list) ? list : []).filter(Boolean);
  return available.some(b => b.id === preferred) ? preferred : available[0]?.id ?? null;
}

/**
 * 新しい会話の欄で選んだ設定を、作るホストに合わせる。選んだエージェントがそのホストに無ければ、エージェントとそれに付く
 * モデル・エフォート・モード・接続先を外す（ホストの既定で作る）。一覧がまだ読めていない（list が null）なら何も外さない
 */
export function fitChoiceToHost(choice, list) {
  if (!choice?.backend || !Array.isArray(list)) return choice;
  if (onHost(list, choice.backend)) return choice;
  return withoutAgent(choice);
}

const onHost = (list, id) => list.some(b => b.id === id);
const withoutAgent = ({ backend: _b, model: _m, effort: _e, mode: _mo, endpoint: _ep, account: _a, ...rest }) => rest;

/**
 * 新しい会話の欄で集めた変更（選んだ順。web/ui/data/session-settings.mjs の draftView が畳む）を、作るホストに合わせる。
 * そのホストに無いエージェントを選んだ変更からは、エージェントとそれに付く値を外す（空になった変更は捨てる）。
 * その後に選んだモデルなどは、ホストの既定のエージェントを見ながら選んだものなので残す。一覧が読めていなければそのまま
 */
export function fitChangesToHost(changes, list) {
  if (!Array.isArray(list) || !Array.isArray(changes)) return changes;
  return changes
    .map(patch => ('backend' in patch && !onHost(list, patch.backend) ? withoutAgent(patch) : patch))
    .filter(patch => Object.keys(patch).length > 0);
}

/**
 * 新しい会話の作業ディレクトリ。手元に作るときは今までどおり（渡された cwd・入力欄の cwd・手元のホーム）。
 * ほかのホストに作るときは、入力欄の cwd がそのホストで選んだものならそれ、違えばそのホストのホーム（読めていなければ '' で、
 * サーバーがそのホストのホームにする）。手元のパスを、ほかのホストに無いフォルダーとして送らない
 */
export function newConversationCwd({ cwd = '', composerCwd = '', cwdHost = '', localHome = '', host = '', hostHome = '' }) {
  if (cwd) return cwd;
  if (!host || isOwnHost(host)) return composerCwd || localHome || '';
  return (composerCwd && cwdHost === host ? composerCwd : hostHome) || '';
}

/**
 * @param {{ request: (command: string, args: object) => Promise<any>, hostStateIfOpen?: (hostId: string) => string | undefined, onChange?: (hostId: string) => void, now?: () => number }} options
 *   request は hostId を付けた問い合わせをそのホストへ送る口（web/host-router.mjs の requestHost）
 */
export function createHostAgents({ request, hostStateIfOpen, onChange = () => {}, now = () => Date.now() }) {
  /** hostId -> { backends, preferred, prefs, auth: Map, failedAt } */
  const entries = new Map();
  const loads = new Map();
  const listing = new Map();   // hostId -> 一覧が読めた（読めなかった）ところまでの約束。ログインの状態は待たない
  const epochs = new Map();   // hostId -> forget した回数（読んでいる間につなぎ直したかを見分ける）
  const rowKits = new Map();
  const remoteOf = (hostId) => (!hostId || isOwnHost(hostId) ? null : hostId);

  async function readAuth(host, backends) {
    const auth = new Map();
    await Promise.all(backends.map(async (b) => {
      const st = await request('authStatus', { backend: b.id, hostId: host }).catch(e => ({ supported: false, error: e?.message ?? String(e) }));
      auth.set(b.id, st ?? { supported: false });
    }));
    return auth;
  }

  /** そのホストのエージェントの一覧・既定・ログインの状態を読む。読んでいる間の呼び出しは同じ約束を返す */
  function load(hostId) {
    const host = remoteOf(hostId);
    if (!host) return Promise.resolve(null);
    if (loads.has(host)) return loads.get(host);
    const started = epochs.get(host) ?? 0;
    const forgotten = () => (epochs.get(host) ?? 0) !== started;
    const reload = () => { loads.delete(host); return load(host); };
    let listed = () => {};
    listing.set(host, new Promise(resolve => { listed = resolve; }));
    const promise = (async () => {
      const [list, prefs] = await Promise.all([
        request('backends', { hostId: host }),
        request('prefs', { hostId: host }).catch(() => null),
      ]);
      if (!Array.isArray(list)) throw new Error('backends');
      // 読んでいる間につなぎ直した（止まっていたクラウドが起きた）なら、古い答えは捨てて読み直す（失敗の印も残さない）
      if (forgotten()) return reload();
      const before = entries.get(host);
      const entry = { backends: list, prefs: prefs ?? {}, preferred: typeof prefs?.backend === 'string' ? prefs.backend : null,
        auth: before?.auth ?? new Map(), failedAt: null };
      entries.set(host, entry);
      onChange(host);
      listed();
      // ログインの状態は一覧を出した後に揃える（CLI を確かめる分だけ遅い。届くまでは「確認中」）
      entry.auth = await readAuth(host, list);
      if (entries.get(host) === entry) onChange(host);
      return entry;
    })().catch(() => {
      if (forgotten()) return reload();
      const before = entries.get(host);
      entries.set(host, before ? { ...before, failedAt: now() } : { backends: null, prefs: {}, preferred: null, auth: new Map(), failedAt: now() });
      onChange(host);
      return entries.get(host);
    }).finally(() => { listed(); if (loads.get(host) === promise) loads.delete(host); });
    loads.set(host, promise);
    return promise;
  }

  /** 読んでいなければ読み始める（読めなかったホストは間を置いてから） */
  function ensure(host) {
    // 表示だけでは停止中のクラウドへ一覧や既定を問い合わせない。
    if (!isHostId(host) || hostStateIfOpen?.(host) === 'cloud-stopped') return entries.get(host) ?? null;
    const entry = entries.get(host);
    if (!loads.has(host) && (!entry || (entry.failedAt != null && now() - entry.failedAt >= HOST_AGENTS_RETRY_MS))) void load(host);
    return entries.get(host) ?? null;
  }

  /** そのホストのエージェントの一覧。手元は null（呼ぶ側が手元の一覧を使う）。ほかのホストでまだ読めていなければ null */
  function listOn(hostId) {
    const host = remoteOf(hostId);
    return host ? ensure(host)?.backends ?? null : null;
  }

  /** 一覧を読み直し、届くまで待つ（ログインの状態の確認は待たない） */
  async function reloadList(hostId) {
    const host = remoteOf(hostId);
    if (!host) return;
    void load(host);
    await listing.get(host);
  }

  return {
    load, listOn, reloadList,
    /** 手元以外のホストか */
    isRemote: (hostId) => remoteOf(hostId) !== null,
    /** そのホストの既定のエージェント（そのホストの prefs の既定。無い・使えなければ先頭）。読めていなければ null */
    defaultOn: (hostId) => { const list = listOn(hostId); return list ? pickHostBackend(list, entries.get(remoteOf(hostId))?.preferred) : null; },
    /** そのホストの prefs（モデル・モードの既定を引く）。読めていなければ {} */
    prefsOn: (hostId) => { const host = remoteOf(hostId); return (host && ensure(host)?.prefs) || {}; },
    capsOn: (hostId, id) => listOn(hostId)?.find(b => b.id === id)?.capabilities ?? {},
    /** そのホストの設定が変わった知らせを、読んである設定に重ねる（手元の設定には混ぜない）。読んでいる途中なら読み直させる */
    receivePrefs(hostId, patch) {
      const host = remoteOf(hostId);
      if (!host) return;
      if (loads.has(host)) { epochs.set(host, (epochs.get(host) ?? 0) + 1); return; }
      const entry = entries.get(host);
      if (!entry) return;
      entry.prefs = { ...entry.prefs, ...patch };
      onChange(host);
    },
    authOn: (hostId, id) => { const host = remoteOf(hostId); return host ? entries.get(host)?.auth.get(id) : undefined; },
    /** そのホストの CLI の状態を裏で読む（モデルの面を開いたとき）。読めなければ前の値のまま（命令を知らない古い Pleiad のホストでは、ずっと無い） */
    readCli(hostId, id) {
      const host = remoteOf(hostId), entry = host && entries.get(host);
      if (!entry) return;
      request('cliSelectionStatus', { backend: id, hostId: host }).then((status) => {
        const outdated = Boolean(status?.newerVersion);
        if (entries.get(host) !== entry || Boolean(entry.outdated?.has(id)) === outdated) return;
        entry.outdated = new Set(entry.outdated);
        if (outdated) entry.outdated.add(id); else entry.outdated.delete(id);
        onChange(host);
      }).catch(() => {});
    },
    /** そのホストの CLI が古いか。readCli で読めているまでは false */
    cliOutdatedOn: (hostId, id) => { const host = remoteOf(hostId); return Boolean(host && entries.get(host)?.outdated?.has(id)); },
    /** そのホストのエージェントの行の部品。ログインはそのホストの PC でする（行に押し先を出さない） */
    rowsOn(hostId) {
      const host = remoteOf(hostId);
      if (!host) return null;
      if (!rowKits.has(host)) {
        rowKits.set(host, createRowKit({ getAuth: id => entries.get(host)?.auth.get(id), getEndpoints: () => null, isRemote: () => true, actions: {}, onChange: () => onChange(host) }));
      }
      return rowKits.get(host);
    },
    /** つなぎ直した・ホストの設定が変わった。次に使うときに読み直す */
    forget(hostId) {
      const host = remoteOf(hostId);
      if (host) { entries.delete(host); epochs.set(host, (epochs.get(host) ?? 0) + 1); } else {
        for (const key of new Set([...entries.keys(), ...loads.keys()])) epochs.set(key, (epochs.get(key) ?? 0) + 1);
        entries.clear();
      }
    },
  };
}
