// ターンと pleiad_shell のコマンドが、会話のシェルへ渡す秘密情報と変数を読む口。読み切れないときの扱いをここにまとめる。
//   - 同じ条件の読みは共有し、前回分がそろっていれば裏で更新して待たずに返す
//   - 時間切れ・失敗のときは、前に読めた値を使う。使うのは、設定の世代（generation）・cwd・only の中身が同じものだけ
//     （取り消した・変えた・絞り込みで外れた値は使い続けない）
//   - 一部の名前だけ読めない・決められないとき（envFor の errored・unplaced）は、同じ条件の前の値でその名前を埋める
//   - 時間切れの後に終わった読みも覚える（次のコマンドが使える）
//   - 読んでいる間に設定が変わったら、絞り込み（only）を決める所から読み直す（readScoped）
//   - それでも渡せなかったものは failed（全部）か unreadable（名前）に入れて返し、記録へ名前と理由だけを残す

const MAX_ENTRIES = 64;
/** 読んでいる間に設定が変わったときに読む回数の上限（1 回目を含む） */
const CHANGED_READ_ATTEMPTS = 3; // wait: 設定の書き込みが続いても、ターンの開始とコマンドを読み直しで止め続けない
const coded = (code) => Object.assign(new Error(code), { code });
const codeOf = e => e?.code === 'SECRETS_TIMEOUT' ? e.code : 'SECRETS_READ_FAILED';
/** 何も渡せないときの返り */
const none = (failed) => ({ vars: {}, entries: [], unreadable: [], transient: [], failed, logins: [] });

/** 今回の読み（envFor の返り）の読めなかった名前を、同じ条件の前の読み old で埋める */
function combine(fresh, old) {
  const vars = { ...fresh.vars };
  const entries = [...fresh.entries];
  const unreadable = new Set(fresh.unreadable);
  const missed = new Map([...(fresh.unplaced ?? []).map(n => [n, 'place']), ...(fresh.errored ?? []).map(n => [n, 'value'])]);
  let reused = 0;
  if (old) {
    for (const name of [...missed.keys()]) {
      const previous = old.entries.find(e => e.name.toUpperCase() === name.toUpperCase());
      if (previous) {
        vars[previous.name] = old.vars[previous.name];
        entries.push(previous);
        missed.delete(name); unreadable.delete(name); reused++;
      } else if (missed.get(name) === 'place' && !old.unreadable.some(n => n.toUpperCase() === name.toUpperCase())) {
        // 前の読みで決まっている: 渡らない名前（この場所に合わない・値が無い）
        missed.delete(name);
        unreadable.delete(name);
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
  }
  return { vars, entries, unreadable: [...unreadable], missed, reused };
}

/**
 * turn が読んだ後に設定が変わった（か、まだ読み切れていない）ときだけ load() で読み直し、渡す環境変数を返す。変わっていなければ null。
 * turn.secretsGen は読み切れたときだけ進める（読めなかった読み直しは、次の呼び出しでもう一度する）
 */
export async function readIfChanged(turn, generation, load) {
  const gen = generation();
  if (turn.secretsGen === gen) return null;
  const read = await load();
  if (!read.failed && !read.transient.length && gen === generation()) turn.secretsGen = gen;
  return read.vars;
}

/**
 * @param {object} o
 * @param {Pick<ReturnType<import('./secrets.mjs').createSecrets>, 'envFor'|'agentList'>} o.secrets
 * @param {() => number} o.generation  秘密情報・変数・API キーの使い道が変わるたびに増える世代
 * @param {number} o.waitMs  1 回の読みを待つ上限
 * @param {(line: string) => void} [o.log]  値は渡さない（名前と理由だけ）
 */
export function createSecretsReader({ secrets, generation, waitMs, log = () => {} }) {
  const cache = new Map();   // [cwd, only] -> { gen, vars, entries, unreadable, missed }
  const inflight = new Map();   // [cwd, only] -> { gen, promise }
  let sequence = 0;   // 完了順が逆でも、同じキーの新しい成功を古い読みで上書きしない
  let logins = null;
  const current = (key) => {
    const hit = cache.get(key);
    if (hit && hit.gen !== generation()) { cache.delete(key); return null; }
    return hit ?? null;
  };
  function remember(key, gen, order, fresh) {
    const previous = current(key);
    const result = combine(fresh, previous);
    // 読んでいる間に設定が変わった結果は覚えない
    if (gen === generation() && order > (previous?.order ?? 0)) {
      cache.delete(key);
      cache.set(key, { gen, order, ...result });
      while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
    }
    return result;
  }
  function share(key, gen, load) {
    const running = inflight.get(key);
    if (running?.gen === gen) return running.promise;
    const promise = Promise.resolve().then(load);
    inflight.set(key, { gen, promise });
    const done = () => { if (inflight.get(key)?.promise === promise) inflight.delete(key); };
    promise.then(done, done);
    return promise;
  }

  /**
   * cwd の会話に渡すもの。{ vars, entries, unreadable（値なし・復号不可）, transient（一時的な失敗）,
   * failed（全部を読めなかったときの理由。そのとき vars は空）, logins }。投げない
   */
  async function read(cwd, { only = null, withLogins = false, cachedOnly = false } = {}) {
    const gen = generation(), order = ++sequence;
    if (only) only = new Set(only);
    const key = JSON.stringify([cwd, only ? [...only].sort() : null]);
    // 伏せ字の判定ではターン用の読みを開始・待機しない。読めなかった名前は vars に含まれない。
    const cached = current(key);
    if (cachedOnly) return cached
      ? { vars: cached.vars, failed: null }
      : { vars: {}, failed: 'SECRETS_UNAVAILABLE' };
    const complete = cached?.missed.size === 0;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ error: coded('SECRETS_TIMEOUT') }), waitMs); });
    const within = (promise) => Promise.race([promise.then(value => ({ value }), error => ({ error })), late]);
    try {
      const env = share(key, gen, async () => {
        // 前回分を返す呼び出しではファイル操作の開始も次の周に回す。
        if (complete) await new Promise(resolve => setImmediate(resolve));
        if (generation() !== gen) throw coded('SECRETS_CHANGED');
        return remember(key, gen, order, await secrets.envFor(cwd, { only }));
      });
      // ログイン情報の一覧は別に読む（こちらの失敗で環境変数を落とさない）
      const list = withLogins ? share('logins:' + key, gen, async () => {
        const { items } = await secrets.agentList({ only, loginsOnly: true });
        const found = items.filter(i => i.kind === 'login');
        if (gen === generation() && order > (logins?.order ?? 0)) logins = { key, gen, order, items: found };
        return found;
      }) : null;
      const envNow = complete ? Promise.resolve({ value: cached, cached: true }) : within(env);
      const [got, listed] = await Promise.all([envNow, list ? within(list) : { value: [] }]);
      if (gen !== generation()) return none('SECRETS_CHANGED');   // 記録は読み直しを諦めた readScoped が残す
      const shownLogins = listed.value ?? (logins && logins.key === key && logins.gen === generation() ? logins.items : []);
      const listFailed = 'error' in listed && shownLogins !== logins?.items;
      if (listFailed) log('LOGIN_LIST_FAILED');
      let result = got.value;
      if ('error' in got) {
        const reason = codeOf(got.error);
        result = current(key);
        if (!result) {
          log('NOT_PASSED ' + reason);
          return { vars: {}, entries: [], unreadable: [], transient: [], failed: reason, listFailed, logins: shownLogins };
        }
        log('REUSED ' + reason);
      }
      if (!('error' in got) && !got.cached && result.reused) log(`REUSED ${result.reused}`);
      if (result.unreadable.length) log(`NOT_PASSED ${result.unreadable.map(name => name + '(' + (result.missed.get(name) ?? 'value') + ')').join(', ')}`);
      return { vars: result.vars, entries: result.entries, unreadable: result.unreadable.filter(name => !result.missed.has(name)),
        transient: [...result.missed.keys()], failed: null, listFailed, logins: shownLogins };
    } finally { clearTimeout(timer); }
  }

  /**
   * 使ってよい秘密情報の id を scope() で決めて read する（絞らないなら null）。決め始めてから読み終わるまでに世代が変わったら、
   * 絞り込みを決める所から読み直す（同意やワークスペースの登録が変わると絞り込みも変わる。値の読みだけをやり直すと、外した値を渡す）。
   * cachedOnly は読み直さない。投げない
   */
  async function readScoped(cwd, scope, { withLogins = false, cachedOnly = false } = {}) {
    const notPassed = (reason) => { log('NOT_PASSED ' + reason); return none(reason); };
    try {
      for (let attempt = 1; attempt <= (cachedOnly ? 1 : CHANGED_READ_ATTEMPTS); attempt++) {
        const gen = generation();
        const only = await scope();
        if (gen !== generation()) continue;
        const result = await read(cwd, { only, withLogins, cachedOnly });
        if (gen === generation()) return result;
      }
      return notPassed('SECRETS_CHANGED');
    } catch { return notPassed('SECRETS_READ_FAILED'); }
  }

  return { read, readScoped };
}
