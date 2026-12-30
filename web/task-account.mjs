// 委譲の子・ネイティブのサブエージェント・別 PC の子と孫が使うアカウント・接続先の表示名を 1 か所で決める
// （docs/specs/host.md、docs/specs/remote-relay.md）。
//
// 結果は 3 種類だけ:
//   accountKind: 'named'   登録したアカウント・互換の接続先・固有の既定接続先（Pleiad Plus など）。accountLabel に伏せ済みの名前
//   accountKind: 'cli'     CLI のログイン（未登録のログイン・アカウントを持たない Devin など）。見る画面の言語で出す
//   accountKind: 'unknown' 届いていない（古いホスト・名前不明の削除済みアカウントなど）。見る画面の言語で出す

/** 別の PC から届くアカウント・接続先の名前の長さの上限（limitSwitches と揃える） */
export const ACCOUNT_LABEL_MAX = 60;

/** 一覧の 2 行目で、モデル名を縮めずにそのまま残す短さの境（opus・sonnet・haiku 等は縮めない） */
export const SHORT_MODEL_LEN = 8;

const ACCOUNT_KINDS = new Set(['named', 'cli', 'unknown']);

// アカウントの見出しは人が付けた表示名なので、メールアドレスを書いていることがある。
// 会話・別の PC へそのまま流さないよう、ローカル部を 1 文字だけ残して伏せる（見出しとして見分けは付く）
export const maskEmail = text => (typeof text === 'string'
  ? text.replace(/([^\s@<>()"'「」（）]?)[^\s@<>()"'「」（）]*@([^\s@<>()"'「」（）]+\.[A-Za-z]{2,})/g, '$1***@$2')
  : null);

/** 名前を 1 行の安全な文字列へ整える（制御文字を除く・メールを伏せる・長さの上限で切る）。空なら null */
export function cleanAccountLabel(value, max = ACCOUNT_LABEL_MAX) {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!trimmed) return null;
  const masked = maskEmail(trimmed);
  if (!masked) return null;
  return [...masked].slice(0, max).join('').trim() || null;
}

/** 別の PC からの便り（task・descendant）に載ったアカウントの印と名前を安全に読む。届いていなければ unknown */
export function readRemoteTaskAccount(ev) {
  const kind = ACCOUNT_KINDS.has(ev?.accountKind) ? ev.accountKind
    : ACCOUNT_KINDS.has(ev?.routing?.target?.accountKind) ? ev.routing.target.accountKind
    : ACCOUNT_KINDS.has(ev?.routing?.accountKind) ? ev.routing.accountKind : null;
  const label = cleanAccountLabel(
    ev?.accountLabel ?? ev?.routing?.target?.accountLabel ?? ev?.routing?.accountLabel
    ?? ev?.routing?.target?.endpointLabel ?? ev?.routing?.endpointLabel ?? null,
  );
  if (kind === 'cli') return { accountKind: 'cli', accountLabel: null };
  if (label) return { accountKind: 'named', accountLabel: label };
  return { accountKind: 'unknown', accountLabel: null };
}

/**
 * タスク・サブエージェント・会話の行から、アカウント・接続先の状態を決める 1 か所の解決。
 *
 * lookup（任意）:
 *   accountName(id, backend)      現在の登録アカウントの名前（id → 名前。無ければ null）
 *   endpointName(id)              現在の互換の接続先の名前（id → 名前。無ければ null）
 *   hasAccounts(backend)          そのエージェントが登録アカウントを持てるか
 *   defaultConnectionLabel(backend) 固有の既定接続先の名前（Pleiad Agent の 'Pleiad Plus' 等。無ければ null）
 *
 * ホストに任せた子（host / hostDescendant）は、ホストの id をこの PC の登録から絶対に引かない。
 */
export function resolveTaskAccount(row, lookup = {}) {
  if (!row || typeof row !== 'object') return { accountKind: 'unknown', accountLabel: null };
  if (row.host || row.hostDescendant) return readRemoteTaskAccount(row);

  const target = row.routing?.target ?? null;
  const backend = row.backend ?? target?.backend ?? null;
  const endpoint = typeof row.endpoint === 'string' && row.endpoint ? row.endpoint
    : typeof target?.endpoint === 'string' && target.endpoint ? target.endpoint : null;
  const endpointLabel = row.endpointLabel ?? target?.endpointLabel ?? null;
  const account = row.account !== undefined ? row.account : target?.account;
  const savedLabel = row.accountLabel ?? target?.accountLabel ?? null;

  // サーバーが解決して載せた種類は、記録の id より先に読む（別の PC の id をこの PC の登録から引かない。
  // 古いサーバーからの行は kind が無いので、下で記録の id・名前から決める）
  const explicitKind = ACCOUNT_KINDS.has(row.accountKind) ? row.accountKind
    : ACCOUNT_KINDS.has(target?.accountKind) ? target.accountKind : null;
  if (explicitKind === 'cli') return { accountKind: 'cli', accountLabel: null };
  if (explicitKind === 'named') {
    const label = cleanAccountLabel(savedLabel);
    return label ? { accountKind: 'named', accountLabel: label } : { accountKind: 'unknown', accountLabel: null };
  }
  if (explicitKind === 'unknown') return { accountKind: 'unknown', accountLabel: null };

  if (endpoint) {
    const name = cleanAccountLabel(lookup.endpointName?.(endpoint) || endpointLabel);
    return name ? { accountKind: 'named', accountLabel: name } : { accountKind: 'unknown', accountLabel: null };
  }

  if (typeof account === 'string' && account) {
    const live = cleanAccountLabel(lookup.accountName?.(account, backend));
    if (live) return { accountKind: 'named', accountLabel: live };
    const saved = cleanAccountLabel(savedLabel);
    if (saved) return { accountKind: 'named', accountLabel: saved };
    return { accountKind: 'unknown', accountLabel: null };
  }

  const defaultLabel = cleanAccountLabel(lookup.defaultConnectionLabel?.(backend));
  if (account === '') {
    return defaultLabel ? { accountKind: 'named', accountLabel: defaultLabel } : { accountKind: 'cli', accountLabel: null };
  }

  if (defaultLabel) return { accountKind: 'named', accountLabel: defaultLabel };
  if (backend && typeof lookup.hasAccounts === 'function' && !lookup.hasAccounts(backend)) {
    return { accountKind: 'cli', accountLabel: null };
  }
  const label = cleanAccountLabel(savedLabel);
  if (label) return { accountKind: 'named', accountLabel: label };
  return { accountKind: 'unknown', accountLabel: null };
}

/** 配信・便りに載せる最小の項目（依頼文や振り分けの記録は載せない） */
export function taskAccountFields(resolved) {
  if (!resolved) return { accountKind: 'unknown' };
  if (resolved.accountKind === 'named' && resolved.accountLabel) {
    return { accountKind: 'named', accountLabel: resolved.accountLabel };
  }
  return { accountKind: resolved.accountKind === 'cli' ? 'cli' : 'unknown' };
}

/** 解決済みのアカウントを見ている画面の言語の文字列にする */
export function formatTaskAccount(resolved, { cliLabel, unknownLabel }) {
  if (!resolved) return unknownLabel;
  if (resolved.accountKind === 'named' && resolved.accountLabel) return resolved.accountLabel;
  if (resolved.accountKind === 'cli') return cliLabel;
  return unknownLabel;
}

/** 解決と表示文字列化を 1 回で行う */
export function taskAccountDisplay(row, lookup, labels) {
  return formatTaskAccount(resolveTaskAccount(row, lookup), labels);
}

/** 親のタスクから、直下のネイティブサブエージェントへ引き継ぐアカウント・接続先の項目 */
export function inheritTaskAccount(parent) {
  if (!parent || typeof parent !== 'object') return {};
  const target = parent.routing?.target ?? null;
  const out = {};
  if (parent.accountKind !== undefined) out.accountKind = parent.accountKind;
  else if (target?.accountKind !== undefined) out.accountKind = target.accountKind;
  if (parent.accountLabel !== undefined) out.accountLabel = parent.accountLabel;
  else if (target?.accountLabel !== undefined) out.accountLabel = target.accountLabel;
  if (!parent.host && !parent.hostDescendant) {
    const account = parent.account !== undefined ? parent.account : target?.account;
    if (account !== undefined) out.account = account;
    const endpoint = parent.endpoint ?? target?.endpoint;
    if (endpoint) out.endpoint = endpoint;
    const endpointLabel = parent.endpointLabel ?? target?.endpointLabel;
    if (endpointLabel) out.endpointLabel = endpointLabel;
  }
  return out;
}

/** バックグラウンドの一覧・詳細の見出し・読み上げ名で共有する「モデル · 思考の強さ · アカウント」の部品 */
export function taskModelParts({ model = '', effort = '', account = '' } = {}) {
  const m = String(model ?? '').trim();
  const e = String(effort ?? '').trim();
  const a = String(account ?? '').trim();
  const keep = [e, a].filter(Boolean).join(' · ');
  const full = [m, e, a].filter(Boolean).join(' · ');
  return { model: m, effort: e, account: a, keep, full, short: m.length > 0 && m.length < SHORT_MODEL_LEN };
}
