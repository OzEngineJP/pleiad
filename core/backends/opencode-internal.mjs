// OpenCode v2（`opencode`）の内部呼出し（題・次の発言の候補・bot の心拍・記憶の整理。core/internal-call.mjs。Issue #180）の置き場と設定。
//
// **opencode には履歴を残さない旗が無い**（`opencode --help`・`opencode run --help`・`opencode serve --help` の v2.0.32 に
// no-history・ephemeral の旗は無い。2026-12-05 に確認）。作成後に削除する方式では、途中で止まった・強制終了した回が
// 本物の `opencode.db` に残る。
// そこで **呼出しごとに使い捨ての置き場を作り、`OPENCODE_DB`・`HOME`・`USERPROFILE`・`XDG_*`・`OPENCODE_CONFIG_DIR` と空の作業場所を
// そこへ向けて 1 回きりの `opencode serve --stdio` を起こして回す**。会話は使い捨て DB にだけ書かれ、本物の `opencode.db` には
// 成功・失敗・中断・強制終了のどれでも何も残らない（実機 v2.0.32 で前後を比較して確認。2026-12-05）。
//
// 認証の保護: `opencode.db`（`credential` 表）と `auth.json` から読んだ資格情報を公式 API（`POST /api/credential`）で使い捨て側へ投入する。
// OAuth 資格情報は `refresh` を空文字に落として渡すため、使い捨て側でリフレッシュトークンが回転・失効して利用者の本物のログインが
// 壊れる事故を構造的に防ぐ。
//
// 道具・MCP・プラグイン・指示・Skills は全停止:
// - `OPENCODE_CONFIG_CONTENT` は利用者の設定からプロバイダー定義と既定モデルだけを引き継ぎ、`plugins: []`・`update: 'disable'` に固定する
// - `OPENCODE_DISABLE_PROJECT_CONFIG=1`・`OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1`・空の作業場所・使い捨て `HOME`/`ProgramData` で設定の読み込みを遮断する
// - セッション作成時に `permission: [{ permission: '*', pattern: '*', action: 'deny' }]` を渡し、全内蔵ツールを定義から除外する
//   （実機 v2.0.32 でツール定義が空になり実行されないことを確認）
// - `permission.asked` / `question.asked` も念のため即拒否する。Pleiad の relay にも接続しない
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { accountPaths } from './opencode-accounts.mjs';
import { mergeConfig, opencodeConfigHome, parseJsonc, projectConfig } from './opencode-context.mjs';
import { allocateInternalHome, removeHome, sweepInternal as sweepHomes } from './internal-home.mjs';

export { removeHome };

/** 使い捨ての場所の親。AGENT_HOST_OPENCODE_INTERNAL_HOME があればそこ（試験が自分の一時の置き場へ向ける） */
export const internalRoot = () => process.env.AGENT_HOST_OPENCODE_INTERNAL_HOME || path.join(os.tmpdir(), 'pleiad-opencode-internal');

/** 前の Pleiad が残した使い捨ての場所を消す（名前の pid が生きていないものだけ） */
export const sweepInternal = (root = internalRoot()) => sweepHomes(root);

const GLOBAL_CONFIG_FILES = ['config.json', 'opencode.json', 'opencode.jsonc'];
const SKILL_DIRS = ['skill', 'skills'];
/** 利用者の設定から内部呼出しへ安全に引き継ぐキー（プロバイダー定義・既定モデルだけ。mcp/plugins/instructions/skills/agent は入れない） */
const ALLOWED_CONFIG_KEYS = Object.freeze(['provider', 'providers', 'model', 'small_model', 'enabled_providers', 'disabled_providers']);
const CREDENTIAL_ENV_RE = /(?:API_KEY|API_TOKEN|ACCESS_TOKEN|AUTH_TOKEN|SECRET_ACCESS_KEY|SESSION_TOKEN)$/i;
const ACCOUNT_CLEARED_ENV = Object.freeze([
  'OPENCODE_CONFIG', 'OPENAI_API_KEY', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN',
  'GITHUB_COPILOT_TOKEN', 'OPENCODE_API_KEY', 'AWS_ACCESS_KEY_ID', 'AWS_PROFILE',
]);

const exists = (p) => fs.stat(p).then((s) => s, () => null);
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

async function readSafeConfig(file) {
  const st = await exists(file);
  if (!st?.isFile()) return null;
  try {
    const parsed = parseJsonc(await fs.readFile(file, 'utf8'));
    return isObject(parsed) ? parsed : null;
  } catch { return null; }
}

/** 利用者の設定から、内部呼出しに要るプロバイダー定義・既定モデルだけを抜き出す */
export function pickInternalConfig(config) {
  if (!isObject(config)) return {};
  const out = {};
  for (const key of ALLOWED_CONFIG_KEYS) {
    if (config[key] !== undefined) out[key] = config[key];
  }
  return out;
}

async function readInheritedConfig(sourceDir) {
  let merged = {};
  for (const name of GLOBAL_CONFIG_FILES) {
    const parsed = await readSafeConfig(path.join(sourceDir, name));
    if (parsed) merged = mergeConfig(merged, pickInternalConfig(parsed));
  }
  return merged;
}

/** OAuth 資格情報から refresh トークンを外す（使い捨て DB 側でリフレッシュトークンを回転・失効させない） */
export function stripOpencodeRefresh(auth) {
  if (!isObject(auth)) return {};
  return Object.fromEntries(Object.entries(auth).map(([id, cred]) => {
    if (!isObject(cred)) return [id, cred];
    if (cred.type === 'oauth') return [id, { ...cred, refresh: '' }];
    return [id, { ...cred }];
  }));
}

/** 非 Windows でシステム全体の設定（managed plist・/etc/opencode 等）に MCP・指示・Skills・プラグインがあれば fail-closed */
export async function assertNoSystemOverrides(platform = process.platform) {
  if (platform === 'win32') return;
  if (platform === 'darwin') {
    const roots = ['/Library/Managed Preferences', path.join('/Library/Managed Preferences', os.userInfo().username)];
    if ((await Promise.all(roots.map((root) => exists(path.join(root, 'ai.opencode.managed.plist'))))).some(Boolean)) {
      throw Object.assign(new Error('OpenCode internal call cannot run when macOS managed preferences are active'), { code: 'INTERNAL_UNAVAILABLE' });
    }
  }
  const system = platform === 'darwin' ? '/Library/Application Support/opencode' : '/etc/opencode';
  const config = await projectConfig(system);
  const hasInstructions = Boolean((await exists(path.join(system, 'AGENTS.md'))) || config.instructions?.length);
  const hasSkills = Boolean(config.skills || (await Promise.all(SKILL_DIRS.map((name) => exists(path.join(system, name))))).some(Boolean));
  const hasMcp = Boolean(Object.keys(config.mcp ?? {}).length);
  const hasPlugins = Boolean(Array.isArray(config.plugins) && config.plugins.length);
  if (hasInstructions || hasSkills || hasMcp || hasPlugins) {
    throw Object.assign(new Error('OpenCode internal call cannot isolate system-wide instructions, skills, MCP servers, or plugins'), { code: 'INTERNAL_UNAVAILABLE' });
  }
}

/** 使い捨て OpenCode サーバーへ資格情報を公式 API で投入する（OAuth は refresh を空にして回転を防ぐ） */
export async function loadInternalCredentials(request, auth) {
  const sanitized = stripOpencodeRefresh(auth);
  for (const [rawID, cred] of Object.entries(sanitized)) {
    if (!isObject(cred)) continue;
    const integrationID = rawID.replace(/\/+$/, '');
    if (!integrationID) continue;
    let value = null;
    if (cred.type === 'api' && typeof cred.key === 'string' && cred.key) {
      value = { type: 'key', key: cred.key, ...(isObject(cred.metadata) ? { metadata: cred.metadata } : {}) };
    } else if (cred.type === 'wellknown' && typeof cred.token === 'string') {
      value = { type: 'key', key: cred.token };
    } else if (cred.type === 'oauth' && typeof cred.access === 'string' && Number.isFinite(cred.expires)) {
      value = {
        type: 'oauth',
        methodID: cred.methodID ?? (integrationID === 'openai' ? 'chatgpt-browser' : ['github-copilot', 'opencode', 'xai'].includes(integrationID) ? 'device' : 'oauth'),
        access: cred.access,
        refresh: '',
        expires: cred.expires,
        metadata: {
          ...(isObject(cred.metadata) ? cred.metadata : {}),
          ...(typeof cred.accountId === 'string' ? { accountID: cred.accountId } : {}),
          ...(typeof cred.enterpriseUrl === 'string' ? { enterpriseUrl: cred.enterpriseUrl } : {}),
        },
      };
    }
    if (!value) continue;
    const id = 'cred_internal_' + crypto.createHash('sha256').update(integrationID).digest('hex').slice(0, 24);
    try {
      await request('POST', '/api/credential', { body: { id, integrationID, label: value.type === 'oauth' ? 'OAuth' : 'API key', value, activate: false } });
      if (cred.type === 'wellknown') {
        await request('POST', '/api/experimental/integration/wellknown', { body: { url: integrationID } });
      }
    } catch { /* 個別の壊れた資格情報で他のプロバイダーまで止めない */ }
  }
}

/**
 * OpenCode 内部呼出し 1 回分の使い捨てホームを作る。
 * @returns {Promise<{ home: string, work: string, dbPath: string, auth: object, smallModel: string | null, env: Record<string, string> }>}
 */
export async function prepareOpencodeInternalHome({ account = null, auth = {}, baseEnv = process.env, root = internalRoot(), configSource = null, platform = process.platform } = {}) {
  await assertNoSystemOverrides(platform);
  const home = allocateInternalHome(root);
  const userHome = path.join(home, 'home');
  const work = path.join(home, 'work');
  const data = path.join(home, 'data');
  const config = path.join(home, 'config');
  const cache = path.join(home, 'cache');
  const state = path.join(home, 'state');
  const dataOpencode = path.join(data, 'opencode');
  const configOpencode = path.join(config, 'opencode');
  const programData = path.join(home, 'program-data');
  const dbPath = path.join(dataOpencode, 'opencode.db');
  const sourceDir = configSource ?? (account ? path.join(accountPaths(account).config, 'opencode') : opencodeConfigHome(baseEnv));
  try {
    const dirs = [userHome, work, dataOpencode, configOpencode, cache, state, ...(platform === 'win32' ? [programData] : [])];
    await Promise.all(dirs.map((d) => fs.mkdir(d, { recursive: true, mode: 0o700 })));
    const inherited = await readInheritedConfig(sourceDir);
    const configContent = { ...inherited, update: 'disable', plugins: [] };
    const smallModel = typeof inherited.small_model === 'string' && inherited.small_model.trim() ? inherited.small_model.trim() : null;
    const isolatedAccountEnv = account ? {
      ...Object.fromEntries(Object.keys(baseEnv ?? {}).filter((k) => CREDENTIAL_ENV_RE.test(k)).map((k) => [k, ''])),
      ...Object.fromEntries(ACCOUNT_CLEARED_ENV.map((k) => [k, ''])),
      AWS_SHARED_CREDENTIALS_FILE: path.join(home, 'aws-credentials'),
      AWS_CONFIG_FILE: path.join(home, 'aws-config'),
      GOOGLE_APPLICATION_CREDENTIALS: path.join(home, 'google-credentials.json'),
    } : {};
    const env = {
      ...isolatedAccountEnv,
      HOME: userHome,
      USERPROFILE: userHome,
      XDG_DATA_HOME: data,
      XDG_CONFIG_HOME: config,
      XDG_CACHE_HOME: cache,
      XDG_STATE_HOME: state,
      OPENCODE_CONFIG_DIR: configOpencode,
      OPENCODE_DB: dbPath,
      OPENCODE_CONFIG: '',
      OPENCODE_CONFIG_CONTENT: JSON.stringify(configContent),
      OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: '1',
      OPENCODE_DISABLE_AUTOUPDATE: '1',
      PLEIAD_OPENCODE_ENV_URL: '',
      PLEIAD_OPENCODE_HOOK_URL: '',
      PLEIAD_OPENCODE_SECRET: '',
      PLEIAD_OPENCODE_RELAY_FILE: '',
      ...(platform === 'win32' ? { ProgramData: programData } : {}),
    };
    return { home, work, dbPath, auth: stripOpencodeRefresh(auth), smallModel, env };
  } catch (error) {
    await removeHome(home);
    throw error;
  }
}

/** OpenCode の step-finish 部品の累計を internal-call の usage 形にする（1 件も無ければ null で 0 扱いにしない） */
export function opencodeInternalUsage(steps) {
  if (!Array.isArray(steps) || !steps.length) return null;
  let inputTokens = 0, outputTokens = 0, cachedTokens = 0, costSum = 0, hasCost = false;
  for (const step of steps) {
    const tokens = step?.tokens ?? {};
    const cacheRead = Number(tokens.cache?.read) || 0;
    inputTokens += (Number(tokens.input) || 0) + cacheRead;
    outputTokens += (Number(tokens.output) || 0) + (Number(tokens.reasoning) || 0);
    cachedTokens += cacheRead;
    if (Number.isFinite(step?.cost)) { costSum += step.cost; hasCost = true; }
  }
  return { inputTokens, outputTokens, cachedTokens, costUsd: hasCost ? costSum : null };
}
