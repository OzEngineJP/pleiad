// 互換の接続先（core/compat-endpoints.mjs）。LLM は呼ばない。偽の互換 API（tests/lib/fake-compat-api.mjs）とだけ話す。
// 保存（確認が通った値だけ）・キーが漏れない・確認の成功と失敗（キー違い・Chat Completions だけ・リダイレクト・公開の http）・
// 使えない接続先で止める・env と Codex の上書きの組み立てを確かめる。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCompatEndpoints, checkEndpoint, claudeCompatEnv, claudeCompatVars, codexCompatThread, codexProviderId, isCodexCompatProviderId, writeClaudeFlagSettings,
  sweepClaudeFlagSettings, normalizeUrl, EndpointError, CheckError, NO_KEY, delegatedEndpoint } from '../../core/compat-endpoints.mjs';
import { endpointContextTokens } from '../../core/endpoint-context.mjs';
import { CODEX_FALLBACK_CONTEXT_TOKENS } from '../../core/codex-model-catalog.mjs';
import { thinkingAlwaysOn } from '../../core/backends/claude-models.mjs';
import { createSecretStore, plainCipher } from '../../core/secret-store.mjs';
import { startFakeCompatApi } from '../lib/fake-compat-api.mjs';

export const name = 'compat-endpoints';
export const title = '互換の接続先: 確認してから保存・キーを出さない・確認の失敗の出し分け・使えない接続先で止める・env と Codex の上書き';

const KEY = 'sk-compat-' + 'k'.repeat(24);
const OTHER = 'sk-compat-' + 'o'.repeat(24);

async function rejects(fn) { try { await fn(); return null; } catch (e) { return e; } }

// SubQ のような返事をする偽の fetch: GET /models は通るが、知らないモデルの推論の要求は model_not_allowed（既定 403）を返す。
// accept に無いモデルは postStatus・postBody の返事になる（素の 401 のときは postBody にモデルと無関係なエラーを渡す）
function fakeCompatFetch(calls, { models = ['subq-savant-1.4', 'subq-savant-latest'], accept = [], postStatus = 403,
  postBody = m => ({ error: { message: `Model '${m}' is not available.`, type: 'invalid_request_error', code: 'model_not_allowed' } }) } = {}) {
  return async (url, opts = {}) => {
    const u = new URL(url);
    let body = null; try { body = JSON.parse(opts.body); } catch {}
    const method = opts.method ?? 'GET';
    calls.push({ method, path: u.pathname + u.search, headers: opts.headers ?? {}, body });
    const json = (o, s) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
    if (method === 'GET' && /\/models$/.test(u.pathname)) {
      if (!models) return json({ error: { message: 'not found' } }, 404);
      return json({ object: 'list', data: models.map(id => ({ id, object: 'model' })) });
    }
    if (method === 'POST') {
      if (accept.includes(body?.model)) return json({ id: 'ok' });
      return json(postBody(body?.model), postStatus);
    }
    return json({ error: { message: 'not found' } }, 404);
  };
}

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-compat-'));
  const api = await startFakeCompatApi({ keys: [KEY], auth: 'bearer' });
  try {
    const secrets = createSecretStore({ file: path.join(dir, 'compat-endpoint-secrets.json'), cipher: plainCipher });
    let clock = Date.now();
    const eps = createCompatEndpoints({ dataDir: dir, secrets, now: () => clock });

    // ---- URL の検査
    t.ok('Claude の URL の末尾の /v1 は断る', (await rejects(() => normalizeUrl('claude', 'https://x.example/v1')))?.message.includes('/v1'));
    t.ok('URL の userinfo は断る', (await rejects(() => normalizeUrl('codex', 'https://u:p@x.example/v1')))?.message.includes('パスワード'));
    t.ok('URL のクエリは断る', (await rejects(() => normalizeUrl('codex', 'https://x.example/v1?a=1'))) instanceof CheckError);
    t.ok('<リソース名> が残っていれば断る', (await rejects(() => normalizeUrl('codex', 'https://<リソース名>.openai.azure.com/openai/v1')))?.message.includes('置き換え'));
    t.ok('末尾の / は落とす', normalizeUrl('codex', 'http://localhost:11434/v1/') === 'http://localhost:11434/v1');

    // ---- Claude: 確認 → 保存
    const input = { agent: 'claude', name: '偽の互換', preset: 'custom', baseUrl: api.url, authMode: 'auto', key: KEY,
      roles: { main: 'fake-large', opus: 'fake-large', sonnet: 'fake-large', haiku: 'vendor/fake-small' } };
    const noReceipt = await rejects(() => eps.save(input, 'nope'));
    t.ok('確認していない値は保存できない', noReceipt?.message.includes('接続を確認'));
    const expiring = await eps.check(input);
    const probe = api.requests.find(r => r.path === '/v1/messages');
    t.ok('確認は POST /v1/messages を max_tokens 1 で 1 回送る', probe && probe.body?.max_tokens === 1 && probe.headers['anthropic-version'] === '2023-06-01');
    t.ok('自動の認証は Bearer から試す', expiring.auth === 'bearer' && probe.headers.authorization === `Bearer ${KEY}`);
    t.ok('モデルの一覧を GET /v1/models で取る', expiring.models.includes('vendor/fake-small') && api.requests.some(r => r.method === 'GET' && r.path.startsWith('/v1/models')));
    t.ok('確認の結果にキーは出ない', !JSON.stringify(expiring).includes(KEY));
    clock += 15 * 60_000 + 1;
    const expired = await rejects(() => eps.save(input, expiring.receipt));
    t.ok('接続確認の受領証は 15 分を過ぎると保存に使えない',
      expired instanceof CheckError && (await eps.list('claude')).endpoints.length === 0);
    const checked = await eps.check(input);
    const changed = await rejects(() => eps.save({ ...input, baseUrl: api.url + '/other' }, checked.receipt));
    t.ok('URL を変えたら受領証は使えない', changed?.message.includes('接続を確認'));
    const missingRole = await rejects(() => eps.save({ ...input, roles: { ...input.roles, haiku: '' } }, checked.receipt));
    t.ok('空の役割があると保存できない', missingRole?.message.includes('Haiku 相当'));
    const { id } = await eps.save(input, checked.receipt);
    t.ok('保存すると ep- の id が付く', /^ep-[a-f0-9]{12}$/.test(id));
    const again = await rejects(() => eps.save(input, checked.receipt));
    t.ok('受領証は 1 回しか使えない', again instanceof CheckError);

    const listed = await eps.list('claude');
    const row = listed.endpoints[0];
    t.ok('一覧はキーを返さず hasKey だけ', row.hasKey === true && !JSON.stringify(listed).includes(KEY));
    t.ok('一覧に確認の結果とモデルが残る', row.lastCheck?.ok === true && row.models.includes('fake-large') && row.auth === 'bearer');
    const onDisk = await fs.readFile(path.join(dir, 'compat-endpoints.json'), 'utf8');
    t.ok('一覧のファイルにキーを書かない', !onDisk.includes(KEY));
    t.ok('キーは秘密の置き場に入る', (await secrets.get('compat-endpoint:' + id))?.key === KEY);

    // ---- 編集: キー欄が空なら保存済みのキーで確かめる
    const edited = await eps.check({ ...input, key: '', name: '名前だけ変える' }, { id });
    await eps.save({ ...input, key: '', name: '名前だけ変える' }, edited.receipt, { id });
    t.ok('編集でキー欄が空なら保存済みのキーを使う', (await eps.get(id)).name === '名前だけ変える' && (await secrets.get('compat-endpoint:' + id))?.key === KEY);

    // ---- 失敗の出し分け
    const badKey = await rejects(() => eps.check({ ...input, key: OTHER }));
    t.ok('キー違いは Bearer と x-api-key の両方で試して断る', badKey?.code === 'auth' && badKey.lines.join('').includes('Bearer と x-api-key の両方'));
    t.ok('キー違いのエラー文にキーを出さない', !JSON.stringify({ m: badKey.message, l: badKey.lines }).includes(OTHER));
    api.set({ auth: 'x-api-key' });
    const xkey = await eps.check(input);
    t.ok('自動の認証は x-api-key に切り替えて通す', xkey.auth === 'x-api-key');
    api.set({ auth: 'bearer', messages: false });
    const notFound = await rejects(() => eps.check(input));
    t.ok('/v1/messages が無ければ URL を確かめるよう言う', notFound?.code === 'not-found' && notFound.message.includes('/v1/messages'));
    api.set({ messages: true, knownModels: ['only-this'] });
    const unknownModel = await eps.check(input);
    t.ok('知らないモデルのエラーでも URL とキーが通れば成功にする', unknownModel.ok && unknownModel.lines.some(l => l.includes('URL とキーは通っています')));
    api.set({ knownModels: [], models: null });
    const withoutProbe = { ...input, roles: { ...input.roles, main: '' } };
    const probeRequests = api.requests.filter(r => r.method === 'POST' && r.path === '/v1/messages').length;
    const noModels = await rejects(() => eps.check(withoutProbe));
    t.ok('モデルの一覧が取れずモデルも決まっていなければ、その旨の失敗にする', noModels?.code === 'models' && noModels.message.includes('モデルの一覧'));
    t.ok('モデルが決まっていなければ仮の名前で確認のリクエストを送らない', api.requests.filter(r => r.method === 'POST' && r.path === '/v1/messages').length === probeRequests);
    api.set({ models: ['fake-large', 'vendor/fake-small'], redirect: true });
    const redirected = await rejects(() => eps.check(input));
    t.ok('リダイレクトは追わない（キーを別の宛先へ送らない）', redirected?.code === 'redirect');
    t.ok('リダイレクト先に要求を送っていない', !api.requests.some(r => r.path.includes('elsewhere')));
    api.set({ redirect: false });
    const publicHttp = await rejects(() => createCompatEndpoints({ dataDir: dir, secrets, lookup: async () => [{ address: '93.184.216.34', family: 4 }] })
      .check({ ...input, baseUrl: 'http://api.example.com' }));
    t.ok('公開のアドレスへの http は断る', publicHttp?.message.includes('https'));
    const privateHttp = await rejects(() => createCompatEndpoints({ dataDir: dir, secrets, lookup: async () => [{ address: '10.0.0.5', family: 4 }], fetchImpl: async () => new Response('{}', { status: 200 }) })
      .check({ ...input, baseUrl: 'http://litellm.internal:4000' }));
    t.ok('社内のアドレスへの http は通す', privateHttp === null, privateHttp?.message);

    // ---- Codex: Responses と Chat Completions だけの先
    const codexInput = { agent: 'codex', name: 'Responses の偽物', preset: 'custom', baseUrl: api.url + '/v1', authMode: 'bearer', key: KEY, roles: { main: 'fake-large' } };
    api.requests.length = 0;
    const cx = await eps.check(codexInput);
    const rq = api.requests.find(r => r.path === '/v1/responses');
    t.ok('Codex の確認は POST /responses を送る', cx.ok && rq && rq.body?.stream === false && rq.headers.authorization === `Bearer ${KEY}`);
    t.ok('Codex のモデルは GET /models で取る', cx.models.includes('fake-large') && api.requests.some(r => r.path === '/v1/models'));
    const { id: codexId } = await eps.save(codexInput, cx.receipt);
    api.set({ responses: false });
    const chatOnly = await rejects(() => eps.check(codexInput));
    t.ok('Chat Completions だけの先は理由を付けて断る', chatOnly?.code === 'chat-only' && chatOnly.message.includes('Chat Completions') && chatOnly.lines.join('').includes('/chat/completions は応答します'));
    t.ok('Chat Completions の見分けは本文の無い要求（生成しない）', api.requests.filter(r => r.path === '/v1/chat/completions').every(r => !r.body?.messages));
    api.set({ chat: false });
    const neither = await rejects(() => eps.check(codexInput));
    t.ok('どちらも無ければ URL を確かめるよう言う', neither?.code === 'not-found');
    api.set({ responses: true, chat: true });
    const codexBad = await rejects(() => eps.check({ ...codexInput, key: OTHER }));
    t.ok('Codex のキー違い', codexBad?.code === 'auth' && !codexBad.lines.join('').includes(OTHER));

    // ---- モデルの拒否と認証の失敗の見分け（SubQ のように知らないモデルに 403 model_not_allowed を返す先）
    const subqCalls = [];
    const subq = await checkEndpoint({ agent: 'codex', preset: 'custom', baseUrl: 'https://subq.example/v1', authMode: 'bearer', key: KEY },
      { fetchImpl: fakeCompatFetch(subqCalls, { accept: ['subq-savant-1.4'] }) });
    const subqPost = subqCalls.find(r => r.method === 'POST' && r.path === '/v1/responses');
    t.ok('Codex はモデルが無ければ一覧の先頭で確かめる', subqPost?.body?.model === 'subq-savant-1.4'
      && subqCalls[0]?.method === 'GET' && subq.models.includes('subq-savant-latest'));
    const fbCalls = [];
    const fb = await rejects(() => checkEndpoint({ agent: 'codex', preset: 'custom', baseUrl: 'https://subq.example/v1', authMode: 'bearer', key: KEY },
      { fetchImpl: fakeCompatFetch(fbCalls, { models: null }) }));
    t.ok('一覧が取れなければ仮の名前では試さず、モデルの一覧が取れない失敗にする', fb?.code === 'models'
      && !fbCalls.some(r => r.method === 'POST' && r.path === '/v1/responses'));
    const e401 = await rejects(() => checkEndpoint({ agent: 'codex', preset: 'custom', baseUrl: 'https://subq.example/v1', authMode: 'bearer', key: KEY },
      { fetchImpl: fakeCompatFetch([], { postStatus: 401, postBody: () => ({ error: { message: 'invalid api key' } }) }) }));
    t.ok('素の 401 は今までどおりキー違い', e401?.code === 'auth');
    const e401m = await rejects(() => checkEndpoint({ agent: 'codex', preset: 'custom', baseUrl: 'https://subq.example/v1', authMode: 'bearer', key: KEY },
      { fetchImpl: fakeCompatFetch([], { postStatus: 401, postBody: () => ({ error: { message: 'Model access is not allowed for this key', code: 'model_not_allowed' } }) }) }));
    t.ok('401 は本文がモデルの話でもキー違い（認証されていない）', e401m?.code === 'auth');
    const claudeCalls = [];
    const cl = await checkEndpoint({ agent: 'claude', preset: 'custom', baseUrl: 'https://subq.example', authMode: 'auto', key: KEY },
      { fetchImpl: fakeCompatFetch(claudeCalls) });
    const claudePosts = claudeCalls.filter(r => r.method === 'POST' && r.path === '/v1/messages');
    t.ok('Claude でモデルを拒否する 403 は別の送り方を試さず成功側', cl.auth === 'bearer' && claudePosts.length === 1
      && cl.lines.some(l => l.includes('受け付けられませんでした')));
    const grokCalls2 = [];
    const gx2 = await checkEndpoint({ agent: 'grok', preset: 'custom', baseUrl: 'https://subq.example/v1', authMode: 'bearer', key: KEY },
      { fetchImpl: fakeCompatFetch(grokCalls2) });
    t.ok('Chat Completions でモデルを拒否する 403 も成功側', gx2.models.includes('subq-savant-1.4')
      && gx2.lines.some(l => l.includes('受け付けられませんでした')));

    // ---- Grok: OpenAI Chat Completions だけ（Anthropic / Responses は選べない）
    const grokInput = { agent: 'grok', name: 'Chat Completions の Grok', preset: 'custom', baseUrl: api.url + '/v1', authMode: 'bearer', key: KEY, roles: { main: 'fake-large' } };
    api.requests.length = 0;
    const gx = await eps.check(grokInput);
    const gr = api.requests.find(r => r.path === '/v1/chat/completions');
    t.ok('Grok の確認は POST /chat/completions を送り、モデルは GET /models で読む', gx.ok && gr?.body?.messages?.[0]?.content === 'ping'
      && gx.models.includes('fake-large') && api.requests.some(r => r.method === 'GET' && r.path === '/v1/models'));
    const { id: grokId } = await eps.save(grokInput, gx.receipt);
    t.ok('Grok 接続先の種類は OpenAI Chat Completions 互換', (await eps.get(grokId)).kind === 'openai-chat-completions');
    t.ok('Grok の接続先 URL に /chat/completions を重ねない', (await rejects(() => normalizeUrl('grok', api.url + '/v1/chat/completions'))) instanceof CheckError);
    const grokBad = await rejects(() => eps.resolve(codexId, 'grok'));
    t.ok('Codex Responses の接続先は Grok で使えない', grokBad instanceof EndpointError && grokBad.code === 'agent');

    // ---- 既定・解決・削除
    t.ok('既定は初めは公式', (await eps.defaultFor('claude')) === '');
    const wrongAgent = await rejects(() => eps.setDefault('codex', id));
    t.ok('別のエージェントの接続先は既定にできない', wrongAgent !== null);
    await eps.setDefault('claude', id);
    t.ok('「既定にする」で既定になる', (await eps.defaultFor('claude')) === id && (await eps.list('claude')).endpoints[0].isDefault);
    t.ok("resolve('') は公式（null）", (await eps.resolve('', 'claude')) === null);
    const resolved = await eps.resolve(id, 'claude');
    t.ok('resolve はキーと役割を返す（server の中だけで使う）', resolved.key === KEY && resolved.roles.haiku === 'vendor/fake-small' && resolved.baseUrl === api.url);
    const agentMismatch = await rejects(() => eps.resolve(codexId, 'claude'));
    t.ok('エージェント違いは止める', agentMismatch instanceof EndpointError && agentMismatch.code === 'agent');
    // 確認に失敗した接続先
    api.set({ keys: [OTHER] });
    const re = await eps.recheck(codexId);
    t.ok('一覧からの確認の失敗を記録する', re.ok === false && (await eps.get(codexId)).lastCheck.ok === false && (await eps.get(codexId)).ready === false);
    const failed = await rejects(() => eps.resolve(codexId, 'codex'));
    t.ok('確認に失敗している接続先は止める（黙って公式に戻さない）', failed instanceof EndpointError && failed.code === 'failed');
    api.set({ keys: [KEY] });
    t.ok('確認し直して通れば使える', (await eps.recheck(codexId)).ok && (await eps.resolve(codexId, 'codex')).key === KEY);
    await eps.remove(id);
    t.ok('削除すると既定も公式に戻る', (await eps.defaultFor('claude')) === '');
    t.ok('削除するとキーも消える', (await secrets.get('compat-endpoint:' + id)) === undefined);
    const deleted = await rejects(() => eps.resolve(id, 'claude'));
    t.ok('削除済みの接続先は止める', deleted instanceof EndpointError && deleted.code === 'deleted');
    await fs.writeFile(path.join(dir, 'compat-endpoints.json'), '{broken');
    t.ok('一覧のファイルが壊れていても新しい会話の既定は公式（止めない）', (await eps.defaultFor('claude')) === '');
    t.ok('一覧のファイルが壊れていれば resolve は止める', (await rejects(() => eps.resolve('ep-000000000000', 'claude'))) !== null);
    await fs.writeFile(path.join(dir, 'compat-endpoints.json'), JSON.stringify({ version: 1, endpoints: [], defaults: {} }));

    // ---- 委譲の規則（決定 3）
    t.ok('同じエージェントへの委譲は親の接続先を継ぐ', delegatedEndpoint('claude', 'claude', 'ep-x') === 'ep-x' && delegatedEndpoint('codex', 'codex', 'ep-y') === 'ep-y');
    t.ok('違うエージェントへの委譲は公式に戻す', delegatedEndpoint('claude', 'codex', 'ep-x') === '' && delegatedEndpoint('codex', 'claude', 'ep-y') === '');
    t.ok('親が公式なら子も公式', delegatedEndpoint('claude', 'claude', '') === '');

    // ---- Claude への注入
    const ep = { id: 'ep-aaaaaaaaaaaa', name: 'X', baseUrl: 'https://gw.example', auth: 'bearer', key: KEY,
      roles: { main: 'm/main', opus: 'm/opus', sonnet: 'm/sonnet', haiku: 'm/haiku' }, options: {} };
    const parent = { PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'sk-parent', ANTHROPIC_BASE_URL: 'https://parent', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-parent', CLAUDE_CODE_USE_BEDROCK: '1' };
    const parentCopy = JSON.stringify(parent);
    const env = claudeCompatEnv(parent, ep, { CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0' });
    t.ok('親の ANTHROPIC_* を上書きする', env.ANTHROPIC_BASE_URL === 'https://gw.example' && env.ANTHROPIC_API_KEY === '' && env.ANTHROPIC_AUTH_TOKEN === KEY);
    t.ok('OAuth トークンを互換の先へ渡さない', env.CLAUDE_CODE_OAUTH_TOKEN === '' && !Object.values(env).includes('sk-ant-oat01-parent'));
    t.ok('CLAUDE_CODE_USE_* を消す', env.CLAUDE_CODE_USE_BEDROCK === '');
    t.ok('役割のモデルを入れる', env.ANTHROPIC_MODEL === 'm/main' && env.ANTHROPIC_DEFAULT_HAIKU_MODEL === 'm/haiku' && env.ANTHROPIC_DEFAULT_OPUS_MODEL === 'm/opus');
    t.ok('settings.json から効く認証ヘッダー・別の宛先の変数を空で打ち消す', env.ANTHROPIC_CUSTOM_HEADERS === '' && env.ANTHROPIC_BETAS === '' && env.ANTHROPIC_BEDROCK_BASE_URL === '');
    t.ok('安定化の変数を入れる', env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS === '1' && env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === '1');
    t.ok('思考を送らない既定では thinking と effort を止める', env.CLAUDE_CODE_DISABLE_THINKING === '1' && env.CLAUDE_CODE_EFFORT_LEVEL === 'unset');
    t.ok('extra と他の変数は残す', env.PATH === '/bin' && env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS === '0');
    t.ok('base は書き換えない', JSON.stringify(parent) === parentCopy);
    const always = claudeCompatVars({ ...ep, roles: { ...ep.roles, main: 'anthropic/claude-opus-5.5' } });
    t.ok('思考を止められないモデルには DISABLE_THINKING を置かない（effort は止める）', always.CLAUDE_CODE_DISABLE_THINKING === '' && always.CLAUDE_CODE_EFFORT_LEVEL === 'unset');
    t.ok('止められるモデルの判定（版 5 以上と Fable だけ）', ['claude-opus-5-5', 'claude-sonnet-5[1m]', 'anthropic/claude-opus-5.5', 'claude-fable-5-2'].every(thinkingAlwaysOn)
      && ['claude-opus-4-8', 'claude-haiku-4-5-20251001', 'claude-3-5-sonnet-20241022', 'm/main', ''].every(n => !thinkingAlwaysOn(n)));
    const thinking = claudeCompatVars({ ...ep, options: { sendThinking: true, contextTokens: 131072 } });
    t.ok('「思考を送る」がオンなら止めない', thinking.CLAUDE_CODE_DISABLE_THINKING === '' && thinking.CLAUDE_CODE_EFFORT_LEVEL === '');
    t.ok('コンテキスト長を申告する', thinking.CLAUDE_CODE_MAX_CONTEXT_TOKENS === '131072');
    const xk = claudeCompatVars({ ...ep, auth: 'x-api-key' });
    t.ok('x-api-key の接続先は ANTHROPIC_API_KEY に入れる', xk.ANTHROPIC_API_KEY === KEY && xk.ANTHROPIC_AUTH_TOKEN === '');
    const nokey = claudeCompatVars({ ...ep, auth: 'none', key: '' });
    t.ok('キーの無い接続先にもダミーの Bearer を入れる（ログイン中の OAuth を送らせない）', nokey.ANTHROPIC_AUTH_TOKEN === NO_KEY);
    const flag = await writeClaudeFlagSettings(dir, ep, { claudeMdExcludes: ['**/CLAUDE.md'] });
    const flagBody = JSON.parse(await fs.readFile(flag.file, 'utf8'));
    t.ok('フラグ設定のファイルに同じ env を書く', flagBody.env.ANTHROPIC_BASE_URL === 'https://gw.example' && flagBody.env.ANTHROPIC_AUTH_TOKEN === KEY);
    t.ok('Pleiad の担当のフラグ設定も同じファイルに入れる', flagBody.claudeMdExcludes?.[0] === '**/CLAUDE.md');
    if (process.platform !== 'win32') t.ok('フラグ設定のファイルは 0600', ((await fs.stat(flag.file)).mode & 0o777) === 0o600);
    await flag.dispose();
    t.ok('dispose でフラグ設定のファイルを消す', await fs.access(flag.file).then(() => false, () => true));
    const stale = await writeClaudeFlagSettings(dir, ep);
    t.ok('起動時の掃除は新しいファイル（別の Pleiad の実行中のもの）を消さない', (await sweepClaudeFlagSettings(dir, { olderThanMs: 60_000 })) === 0 && await fs.access(stale.file).then(() => true, () => false));
    t.ok('残ったフラグ設定のファイルを起動時に片付ける', (await sweepClaudeFlagSettings(dir)) === 1 && await fs.access(stale.file).then(() => false, () => true));

    // ---- Codex への注入
    const cep = { id: 'ep-bbbbbbbbbbbb', name: 'Y', baseUrl: 'https://gw.example/v1', auth: 'bearer', key: KEY, roles: { main: 'x' }, options: { contextTokens: 32768 } };
    const thread = codexCompatThread(cep);
    const def = thread.config[`model_providers.${thread.modelProvider}`];
    t.ok('Codex は modelProvider と model_providers.<id> を渡す', /^ply_ep_b+_[0-9a-f]{8}$/.test(thread.modelProvider) && def.base_url === cep.baseUrl && def.wire_api === 'responses');
    t.ok('Codex の鍵は experimental_bearer_token（argv に出ない）', def.experimental_bearer_token === KEY && !def.env_key);
    t.ok('Codex のコンテキスト長', thread.config.model_context_window === 32768);
    {
      const listed = { ...cep, options: {}, roles: { main: 'a' }, modelInfo: { a: { context: 128_000 }, b: { context: 64_000 } } };
      t.ok('設定に長さが無ければ、接続先の一覧の長さ（使うモデルの分）が Codex に渡る',
        codexCompatThread(listed).config.model_context_window === 128_000 && codexCompatThread(listed, { model: 'b' }).config.model_context_window === 64_000);
      const declared = { ...listed, options: { contextTokens: 32_000 } };
      t.ok('設定の長さは一覧より先', codexCompatThread(declared, { model: 'b' }).config.model_context_window === 32_000 && endpointContextTokens(declared, 'a') === 32_000);
      t.ok('設定にも一覧にも無ければ分からない（Codex に渡さない）',
        endpointContextTokens(listed, 'unknown') === null && !('model_context_window' in codexCompatThread(listed, { model: 'unknown' }).config));
    }
    {
      // Codex の既定の上限より長いモデルは、1 行だけのモデル一覧で長さを渡す
      const dataDir = path.join(dir, 'catalog');
      const of = (contextTokens, more = {}) => codexCompatThread({ ...cep, options: contextTokens ? { contextTokens } : {} }, { dataDir, ...more });
      const limit = of(CODEX_FALLBACK_CONTEXT_TOKENS);
      const unknown = of(null);
      t.ok('上限以下の長さは model_context_window で渡し、一覧のファイルは作らない', CODEX_FALLBACK_CONTEXT_TOKENS === 272_000
        && limit.config.model_context_window === 272_000 && !('model_catalog_json' in limit.config)
        && of(32_768).config.model_context_window === 32_768 && await fs.access(path.join(dataDir, 'run')).then(() => false, () => true));
      t.ok('長さが分からなければ、どちらも渡さない', unknown.contextTokens === null && !('model_context_window' in unknown.config) && !('model_catalog_json' in unknown.config));
      const long = of(272_001);
      const file = long.config.model_catalog_json;
      t.ok('上限より長ければ、model_context_window ではなく一覧のファイルを渡す', path.dirname(file ?? '') === path.join(dataDir, 'run')
        && !('model_context_window' in long.config) && long.contextTokens === 272_001);
      const noDir = codexCompatThread({ ...cep, options: { contextTokens: 4_000_000 } });
      t.ok('データ置き場が渡らなければ model_context_window のまま', noDir.config.model_context_window === 4_000_000 && !('model_catalog_json' in noDir.config));
      const text = await fs.readFile(file, 'utf8');
      const { models } = JSON.parse(text);
      const row = models[0];
      t.ok('一覧は使うモデル 1 行で、長さと上限が同じ', models.length === 1 && row.slug === 'x' && row.display_name === 'x'
        && row.context_window === 272_001 && row.max_context_window === 272_001 && row.effective_context_window_percent === 95);
      t.ok('行は一覧に無いモデルの既定のまま（道具を落とす use_responses_lite などを立てない）', row.use_responses_lite === false && row.supports_search_tool === false
        && row.include_skills_usage_instructions === false && row.include_plugin_usage_instructions === false && row.include_apps_usage_instructions === false
        && row.apply_patch_tool_type === null && row.shell_type === 'unified_exec');
      t.ok('推論の強さは全部並べ（役割に強さを書いたサブエージェントが断られない）、ultra は一覧なしと同じ medium を送る',
        ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].every(e => row.supported_reasoning_levels.some(l => l.effort === e))
        && row.multi_agent_reasoning_effort === 'medium');
      t.ok('基本の指示は Codex の既定の文で、計画の道具が切のときはその節を除く', row.base_instructions.startsWith('You are a coding agent')
        && !row.base_instructions.includes('## Planning') && !row.base_instructions.includes('## `update_plan`') && row.base_instructions.includes('## Task execution'));
      const planned = JSON.parse(await fs.readFile(of(272_001, { updatePlan: true }).config.model_catalog_json, 'utf8')).models[0].base_instructions;
      t.ok('計画の道具が有効なら節を残す', planned.includes('## Planning') && planned.includes('## `update_plan`'));
      t.ok('一覧に鍵・URL・接続先の名前と id を入れない', [KEY, 'gw.example', cep.id, '"Y"'].every(s => !text.includes(s)) && !file.includes(cep.id));
      const before = (await fs.stat(file)).mtimeMs;
      await new Promise(r => setTimeout(r, 30));
      const again = of(272_001).config.model_catalog_json;
      t.ok('同じ中身なら同じファイルで、書き直さない', again === file && (await fs.stat(file)).mtimeMs === before);
      t.ok('長さが違えば別のファイル', of(950_000).config.model_catalog_json !== file);
      t.ok('書きかけのファイルを残さない', (await fs.readdir(path.join(dataDir, 'run'))).every(n => /^codex-models-[0-9a-f]{16}\.json$/.test(n)));
    }
    t.ok('画像を扱えるか不明なモデルでは view_image を閉じる', thread.config['features.view_image'] === false);
    const seen = { ...cep, modelInfo: { x: { vision: true }, y: { vision: false }, z: { vision: true } } };
    t.ok('vision が真なら view_image を閉じない', !('features.view_image' in codexCompatThread(seen).config));
    t.ok('vision が偽なら view_image を閉じる', codexCompatThread({ ...seen, roles: { main: 'y' } }).config['features.view_image'] === false);
    t.ok('選んだモデルが不明なら、既定が画像を扱えても view_image を閉じる', codexCompatThread(seen, { model: 'unknown' }).config['features.view_image'] === false);
    t.ok('選んだモデルが画像を扱えるなら、既定が不明でも view_image を閉じない', !('features.view_image' in codexCompatThread({ ...cep, modelInfo: { z: { vision: true } } }, { model: 'z' }).config));
    const az = codexCompatThread({ ...cep, auth: 'api-key' }).config;
    t.ok('api-key の接続先は http_headers', Object.values(az).find(v => v?.http_headers)?.http_headers['api-key'] === KEY);
    t.ok('接続情報が変われば provider の id も変わる', codexProviderId(cep) !== codexProviderId({ ...cep, key: OTHER }) && codexProviderId(cep) === codexProviderId({ ...cep }));
    t.ok('provider の id にキーそのものは入らない', !codexProviderId(cep).includes('compat'));
    // 記録された id で再開する: 名前は記録のもの、中身は今の接続先、変わったかの印（providerKey）は計算した id
    t.ok('記録が無ければ計算した id が名前になり、印と同じ', thread.providerKey === codexProviderId(cep) && thread.modelProvider === thread.providerKey);
    const keyChanged = { ...cep, key: OTHER };
    const rec = codexCompatThread(keyChanged, { recordedProvider: thread.modelProvider });
    const recDef = rec.config[`model_providers.${thread.modelProvider}`];
    t.ok('記録された id を名前にし、定義の中身は今の鍵・URL', rec.modelProvider === thread.modelProvider && recDef.experimental_bearer_token === OTHER && recDef.base_url === cep.baseUrl
      && Object.keys(rec.config).filter(k => k.startsWith('model_providers.')).length === 1);
    t.ok('印は計算した id のまま（鍵が変われば変わる）', rec.providerKey === codexProviderId(keyChanged) && rec.providerKey !== thread.providerKey);
    const pleiad = codexCompatThread(cep, { recordedProvider: 'pleiad_ep_bbbbbbbbbbbb_0123abcd' });
    t.ok('pleiad_ の記録も受ける', pleiad.modelProvider === 'pleiad_ep_bbbbbbbbbbbb_0123abcd' && Boolean(pleiad.config['model_providers.pleiad_ep_bbbbbbbbbbbb_0123abcd']));
    t.ok('互換の id でない記録（公式の openai・不正な値）は使わない', ['openai', '', null, 'x y', 'ply_', 'ply_a-b'].every(r => codexCompatThread(cep, { recordedProvider: r }).modelProvider === thread.modelProvider));
    t.ok('isCodexCompatProviderId は ply_ と pleiad_ だけ', isCodexCompatProviderId('ply_ep_x_1') && isCodexCompatProviderId('pleiad_ep_x_1') && !isCodexCompatProviderId('openai') && !isCodexCompatProviderId('ply_'));
  } finally {
    await api.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
