// 操作の権限。主体 × 危険度 × 呼び出しが束縛された会話の承認モード → allow | ask | deny | hidden。
// 純関数だけ（server・store には依存しない）。表は tests/unit/ops-policy.mjs が全組み合わせで固定する。
//
// 主体は 2 つ。
//   human   画面（PC・リモートの端末・モバイル）。全部通す。
//   agent   Pleiad の中の AI の MCP・CLI・`pleiad mcp` をまとめたもの。どこから来たかは via（記録のため）、
//           どの会話に束縛されているかは sessionId。権限は記録の by や via ではなく、この判定で決める。
//
// 危険度は 4 段。
//   read        読むだけ
//   write       Pleiad の状態を変える（題・状態・圧縮の閾値など）
//   guarded     関所を緩める・権限を広げる・取り返しがつかない（MCP の登録・Hooks・computer use の許可・接続先の削除など）
//   human-only  下の HUMAN_ONLY の 5 つだけ（AI の稼働と承認・秘密の値・アカウント・接続先の既定・リモートのペアリング）。agent には出さない
//               Pleiad の機能はほかは全部 agent も使える。5 つに当たらない操作を human-only にしない（tests/lint-ops.mjs が落とす）
//
// agent の guarded は、束縛された会話の承認モード（core/modes.mjs の軸）で決める。
//   scope が none / readonly                  → deny（READ_ONLY_MODE。write も同じ）
//   scope が full かつ autonomy が never      → allow（その会話はデータ置き場を直接書き換えられるので、ここで止めても防壁にならない。記録は残す）
//   それ以外（ask・judge、sandbox で閉じた never） → ask（会話の承認カード。段階 2）
//   会話に束縛されていない（外のターミナルの CLI・外の AI の MCP） → deny（NEEDS_UI。画面へ誘導）
import { modePosition, scopeRank } from '../modes.mjs';

export const RISKS = ['read', 'write', 'guarded', 'human-only'];
export const DECISIONS = ['allow', 'ask', 'deny', 'hidden'];

/**
 * human-only にしてよいものの全部。WS のコマンド（commands）と設定の一覧のキー（settings）と、WS のコマンドを持たない操作の id（ops）。
 * ここに無いものは human-only にしない（操作の risk・tests/ops-baseline.json の human-only・設定の risk を tests/lint-ops.mjs が突き合わせる）。
 * 足すときは docs/decisions/human-only-controls.md に従う。
 */
export const HUMAN_ONLY = Object.freeze({
  // 承認モード。AI が自分の関所を緩められると承認フローが意味を失う。承認カードへの応答も同じ。bot の承認モード（bots.setMode）も
  // bot の全体スイッチも人が決める。bot が実行中に全体を止めると、自分の応答を待つことになる。
  mode: { commands: ['setMode', 'resolvePermission'], settings: ['mode', 'botEnabled'], ops: ['bots.setMode'] },
  // 秘密の値を入れる・消す・認可する・割り当てる（API キー: 入れる・差し替える・消す・自動選択に使うキーを選ぶ・移行の案内の答え。互換の接続先のキー・MCP の OAuth。古い口の委譲の自動選択のキー）。秘密情報と変数: 人の項目の秘密の値・パスワードを入れる・差し替える・.env の取り込み・入力のカードへの答え。
  // チャンネルの通話に入る・席を延ばす（call.join・call.state）も、返りに TURN の鍵（秘密の値）を載せるので人の画面だけ（humanSecretOutput）
  secrets: { commands: ['setApiKey', 'deleteApiKey', 'setApiKeyUse', 'resolveApiKeyGuide', 'compatEndpointCheck', 'compatEndpointSave', 'mcpAuthStart', 'mcpAuthLogout'], settings: [], ops: ['routines.rotateSecret', 'secrets.save', 'secrets.import', 'secrets.answerRequest', 'call.join', 'call.state'] },
  // アカウント（契約・課金の主体）。一覧も含む。契約の主体として、提供元の規約に同意する操作（Claude Agent SDK の取得）もここ。
  // bot が動くアカウント（bots.setAccount）も同じ: どの契約の枠で動くかを AI が自分で選び直せない
  accounts: { commands: ['saveClaudeAccount', 'deleteClaudeAccount', 'claudeLoginStart', 'claudeLoginCode', 'claudeLoginCancel', 'authLogin', 'authLogout', 'authSubmit', 'authCancel', 'claudeAccounts',
    // Claude Agent SDK の取得。Anthropic の規約への同意を含むので、人が案内を読んで押す
    'claudeSdkInstall',
    // Pleiad Plus のログイン（外のブラウザー + ループバック + PKCE）とログアウト。アカウントの契約主体なので人だけ
    'plusBillingRefresh', 'plusSettingsLink', 'plusLogin', 'plusLoginCancel', 'plusLogout',
    // Plus のアカウントのプロフィール画像と表示名（同じ組織の人に見える顔と名前）。本人の見た目なので人だけ。ペアリング済みの端末からも変えられる
    'plusAvatarSet', 'plusAvatarGoogle', 'plusAvatarDelete', 'plusProfileSet'], settings: ['claudeAccount', 'account'], ops: ['accounts.list', 'accounts.create', 'accounts.rename', 'accounts.remove', 'accounts.login', 'accounts.cancel', 'bots.setAccount', 'bots.setHost', 'bots.routing', 'bots.setRouting', 'accounts.setConnectors', 'accounts.refreshConnectors'] },
  // 新しい会話の接続先の既定（会話の送り先を、人が確かめていない先へ黙って替えない）
  endpointDefault: { commands: ['compatEndpointDefault'], settings: [] },
  // リモートのペアリングと外に開く設定（端末の一覧を含む）。
  // 共有ホストの同意と、ワークスペースごとに使ってよい秘密情報・作業フォルダー（設定 › 共有。core/remote/shared-host-policy.mjs）も外に開く設定
  remotePairing: { commands: ['remotePairingStart', 'remotePairingCancel', 'remotePairingApprove', 'remotePairingDeny', 'remoteRevoke', 'remoteRevokedHide', 'remotePlusRequestsResume', 'remotePcWorkspaces', 'setRemoteSettings', 'plusHostRebind',
    'sharedHostPolicy', 'sharedHostPolicySet'], settings: [] },
});
/**
 * ホストの PC の画面だけでできる命令。中継越しの端末の画面から来たものは 403 host_only で断る。
 * 中継の設定・「ほかの端末からの操作を許可する」・Plus のつなぎ直し・ペアリングのコードと承認・公式の中継からの申し込みの再開・Plus のログインとログアウト。取り消しは端末からもできる。
 * 操作の一覧の口から来る同じ種類の操作（同期のスイッチ・やり直し・登録し直し）は、操作の定義の hostScreenOnly で断る
 */
export const HOST_ONLY_COMMANDS = new Set([
  'setRemoteSettings', 'remotePairingStart', 'remotePairingCancel', 'remotePairingApprove', 'remotePairingDeny', 'plusHostRebind',
  'plusBillingRefresh', 'plusSettingsLink', 'plusLogin', 'plusLoginCancel', 'plusLogout', 'remotePlusRequestsResume', 'remotePcWorkspaces',
  'sharedHostPolicy', 'sharedHostPolicySet',
]);
/**
 * 画面が、どの PC あての操作かを hostId で名乗る命令と操作（op）。別の PC を見ている間に、この PC の共有や許可を変えないための最後の守り。
 *   widening   使える相手・端末・同期の範囲を広げる。hostId が無い・この PC でないなら断る
 *   narrowing  止める・取り消す。急いで止められるように、hostId が無ければ通し、別の PC の id のときだけ断る
 * 画面の表（web/host-destinations.mjs）と同じ中身かを tests/unit/host-destinations.mjs が確かめる
 */
export const HOST_TARGET = Object.freeze({
  widening: {
    commands: ['sharedHostPolicySet', 'setRemoteSettings', 'remotePairingStart', 'remotePairingApprove', 'remotePcWorkspaces', 'remotePlusRequestsResume', 'plusHostRebind'],
    ops: ['plus.syncSetEnabled', 'plus.syncApprove', 'plus.syncAcceptRestart', 'plus.syncRecoveryStop', 'plus.hostReregister'],
  },
  narrowing: { commands: ['remoteRevoke', 'remotePairingCancel', 'remotePairingDeny'], ops: ['plus.syncDeny'] },
});
/**
 * 画面から来た命令が、この PC あてではないか。
 * @param {string} command
 * @param {any} args       命令の引数。宛先は外側の hostId（invoke の内側の args.hostId は、操作の相手の PC で別の物）
 * @param {(string|null|undefined)[]} ownIds  この PC の id として認める物
 */
export function isForAnotherHost(command, args, ownIds) {
  const [list, name] = command === 'invoke' ? ['ops', args?.op] : ['commands', command];
  const hostId = args?.hostId || null;
  const own = hostId !== null && ownIds.includes(hostId);
  if (HOST_TARGET.widening[list].includes(name)) return !own;
  return HOST_TARGET.narrowing[list].includes(name) && hostId !== null && !own;
}
export const HUMAN_ONLY_COMMANDS = new Set(Object.values(HUMAN_ONLY).flatMap((x) => x.commands));
export const HUMAN_ONLY_SETTINGS = new Set(Object.values(HUMAN_ONLY).flatMap((x) => x.settings));
export const HUMAN_ONLY_OPS = new Set(Object.values(HUMAN_ONLY).flatMap((x) => x.ops ?? []));

export const riskRank = (risk) => RISKS.indexOf(risk);

/** 値に依って危険度が上がる操作（riskOf）の結果は、定義の risk より下げない。 */
export const maxRisk = (a, b) => (riskRank(b) > riskRank(a) ? b : a);

// 返す形: { decision, code?, reason }。code は deny のときの失敗の種類（画面と CLI がコードで見分ける）。
const allow = (reason) => ({ decision: 'allow', reason });
const ask = (reason) => ({ decision: 'ask', reason });
const deny = (code, reason) => ({ decision: 'deny', code, reason });
const hidden = (reason) => ({ decision: 'hidden', reason });

/**
 * @param principal { by: 'human' } | { by: 'agent', sessionId?: string|null, mode?: modes() の 1 エントリ }
 *                  mode は束縛された会話の承認モード。会話が分からない（束縛されているのに引けない）ときは弱い側（workspace・ask）に倒す
 * @param risk      'read' | 'write' | 'guarded' | 'human-only'
 * @param opts      { modeGate?: false }  write 以上を読み取り・計画モードの会話から断る規則を外す（既定は掛ける）
 */
export function decide(principal, risk, opts = {}) {
  if (!RISKS.includes(risk)) return deny('INVALID_RISK', `unknown risk: ${risk}`);
  if (principal?.by === 'human') return allow('human');
  if (principal?.by !== 'agent') return deny('INVALID_PRINCIPAL', `unknown principal: ${principal?.by}`);

  if (risk === 'human-only') return hidden('human-only');
  if (risk === 'read') return allow('read');

  const bound = typeof principal.sessionId === 'string' && principal.sessionId !== '';
  const position = bound ? modePosition(principal.mode) : null;

  if (bound && opts.modeGate !== false && scopeRank(position.scope) <= scopeRank('readonly'))
    return deny('READ_ONLY_MODE', `scope=${position.scope}`);

  if (risk === 'write') return allow('write');

  // guarded
  if (!bound) return deny('NEEDS_UI', 'unbound');
  // modeGate: false の操作でも、権限を広げる変更は自分で読み取りの会話から通さない
  if (scopeRank(position.scope) <= scopeRank('readonly')) return deny('READ_ONLY_MODE', `scope=${position.scope}`);
  if (position.scope === 'full' && position.autonomy === 'never') return allow('mode-never-full');
  return ask('mode-needs-approval');
}

/** 一覧に出すか。human-only は agent の一覧・list_ops のどこにも出さない（呼ばれても NOT_FOUND と同じに見せる）。 */
export const visibleTo = (principal, risk) => decide(principal, risk).decision !== 'hidden';
