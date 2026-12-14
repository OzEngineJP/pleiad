// Claude の起動の env: 親の認証の env が子の CLI へそのまま渡り（アカウント指定なし）、互換の接続先では上書きされて、旧名の env が混じらない。
// LLM も本物の CLI も呼ばない（起動の入力を記録する偽の CLI。tests/lib/launch-record-cli.mjs）。認証の値は固定の偽物だけ。
// 登録したアカウント（専用フォルダ・コネクターのオンオフ）の起動は tests/unit/claude-connectors-auth.mjs が確かめる。
import { fileURLToPath } from 'node:url';
import { recordAll, FAKE } from '../lib/claude-launch-record.mjs';

export const name = 'claude-launch-env';
export const title = 'Claude の起動: 親の認証の env の渡り方・互換の接続先の上書き・旧名の env が混じらない（認証は偽物のみ）';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
// 子の CLI を起こす経路（保持役への起動の変換 heldSpawn は子の CLI を起こさない）
const ROUTES = ['runTurn', 'internalTurn', 'suggestTitle', 'modelList', 'connectorList', 'usage'];
const AUTH = /TOKEN|API_KEY|CONFIG_DIR|BASE_URL|CLAUDE_CODE_USE_/i;
const authOf = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => AUTH.test(k)));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default async function (t) {
  const labels = ['plain/none/none', 'allAuth/none/none', 'lowerCase/none/none', 'emptyOauth/none/none', 'plain/none/compat', 'allAuth/none/compat'];
  const rec = await recordAll({ root: REPO, only: labels });
  const procOf = (label, route) => rec[label]?.[route]?.proc ?? null;
  const every = (label, routes, ok) => routes.every((r) => { const p = procOf(label, r); return p && ok(p.env, r); });

  t.ok('どの経路でも子の CLI が起こされ、引数がある',
    labels.every((l) => (l.endsWith('/compat') ? ['runTurn', 'internalTurn', 'suggestTitle'] : ROUTES).every((r) => procOf(l, r)?.argv.length > 0)));

  t.ok('親に認証の env が無ければ、子にも認証の env を渡さない', every('plain/none/none', ROUTES, (env) => eq(authOf(env), {})));

  const ALL = { ANTHROPIC_API_KEY: FAKE.apiKey, ANTHROPIC_AUTH_TOKEN: FAKE.authToken, CLAUDE_CODE_OAUTH_TOKEN: FAKE.parentOauth, CLAUDE_CONFIG_DIR: FAKE.configDir };
  t.ok('親の認証の env（API キー・認証トークン・OAuth トークン・設定の置き場）は、アカウント指定なしならどの経路でもそのまま子へ渡る',
    every('allAuth/none/none', ROUTES, (env) => eq(authOf(env), ALL)));
  t.ok('名前の大文字小文字が違う親の env もそのまま渡り、別名に直さない',
    every('lowerCase/none/none', ROUTES, (env) => eq(authOf(env), { Claude_Config_Dir: FAKE.configDir, claude_code_oauth_token: FAKE.parentOauth })));
  t.ok('親の OAuth トークンが空文字なら、空文字のまま渡る', every('emptyOauth/none/none', ROUTES, (env) => eq(authOf(env), { CLAUDE_CODE_OAUTH_TOKEN: '' })));

  // 互換の接続先: 接続先の鍵と URL を渡し、親の認証・他のクラウドの切り替えは空で潰す（親が持つ設定の置き場だけ残る）
  const compatTurns = ['runTurn', 'internalTurn', 'suggestTitle'];
  for (const label of ['plain/none/compat', 'allAuth/none/compat']) {
    t.ok(`互換の接続先（${label}）: 接続先の URL と鍵を渡し、親の API キー・OAuth・他のクラウドの切り替えは空で潰す`,
      every(label, compatTurns, (env) => env.ANTHROPIC_BASE_URL === 'https://compat.example.invalid' && env.ANTHROPIC_AUTH_TOKEN === FAKE.endpointKey
        && env.ANTHROPIC_API_KEY === '' && env.CLAUDE_CODE_OAUTH_TOKEN === ''
        && ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_GATEWAY', 'CLAUDE_CODE_USE_MANTLE', 'CLAUDE_CODE_USE_ANTHROPIC_AWS'].every((k) => env[k] === '')));
  }
  t.ok('互換の接続先では、親の API キー・OAuth・認証トークンの偽の値が子に残らない',
    every('allAuth/none/compat', compatTurns, (env) => ![FAKE.apiKey, FAKE.parentOauth, FAKE.authToken].some((v) => Object.values(env).includes(v))));

  // 旧名（AGENT_HOST_*・PLY_*）の env を子へ渡さない（移行期間に併せて渡す変数が増えたら、許可の一覧に明示して足す） // legacy-name-ok
  const ALLOWED_LEGACY = new Set(['AGENT_HOST_DATA']); // データ置き場は core/paths.cjs が旧名で渡す。旧名を先に読む
  const legacy = [];
  for (const [label, byRoute] of Object.entries(rec)) for (const [route, r] of Object.entries(byRoute)) {
    for (const k of Object.keys(r.proc?.env ?? {})) if (/^(AGENT_HOST_|PLY_)/.test(k) && !ALLOWED_LEGACY.has(k)) legacy.push(`${label} ${route} ${k}`); // legacy-name-ok
  }
  t.ok('子へ渡る env に旧名が混じらない', legacy.length === 0, legacy.slice(0, 5).join(' | '));
}
