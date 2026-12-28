import { claimToken } from './mcp-token.mjs';
import { agentT } from './i18n.mjs';
import { withElapsed } from './execution-budget.mjs';
import { DEFAULT_KINDS } from './delegation-routing.mjs';
import { DEFAULT_AGENT_IDS } from './backends/agents.mjs';
import { resolveLegacyToolName } from './legacy-names.mjs';
import { CONTEXT_LIMIT_MIN } from './compaction-settings.mjs';

export const AGENTS_MCP_PATH = '/mcp/agents';
// 文はエージェントに渡すので会話の言語で引く（agent 名前空間）。en は以前の英語の固定文と同じ
/**
 * pleiad_agents の instructions。locale は会話の言語、backends は backend に書けるエージェント（有効なもの）。
 * routing は委譲先の自動選択（設定 › 委譲）が有効か。無効なら「backend を省くと Pleiad が選ぶ」とは言わず、backend を必ず書かせる文にする
 * （bridge.routingOff。ツールの説明も同じ。docs/specs/host.md）。
 * 有効なときの文は 1 字も変えない（同じバイト列にしてプロンプトのキャッシュを外さない）
 */
export const agentInstructions = (locale, backends = DEFAULT_AGENT_IDS, routing = true) => {
  const vars = { backends: [...backends].join(', ') };
  return routing ? agentT(locale, 'bridge.instructions', vars) : agentT(locale, 'bridge.routingOff.instructions', vars);
};
const str = { type: 'string' };
const tool = (name, description, properties, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });
// i18n-dynamic: agent:bridge.kinds.
/**
 * kind の一覧と定義（ツールの説明と、kind が無い・不正なときのエラーに載せる。docs/specs/host.md）。
 * kinds は設定の作業の種類（{ id, name, desc }。利用者が直せるので、エージェントが書く id と説明はここから引く）。
 * desc が空の内蔵の種類は辞書の説明、辞書にも無ければ名前か id
 */
export const kindDescription = (locale, k) => {
  const desc = k.desc || agentT(locale, `bridge.kinds.${k.id}`);
  return desc === `bridge.kinds.${k.id}` ? (k.name || k.id) : desc;
};
export const kindList = (locale, kinds = DEFAULT_KINDS) => kinds.map(k => `- ${k.id}: ${kindDescription(locale, k)}`).join('\n');
// ホストの表示。説明（会話のあいだ固定）には名前だけ、liveTargets（変わったかを見る値）には withState でオンライン・オフラインも付ける。
// 接続・切断のたびに説明が変わらないように（オフラインのホストへは呼んだ時に失敗する。bridge.hosts にそう書く）
const hostList = (locale, hosts, withState = false) => hosts.map(h => (withState && !h.online ? `${h.name} (${agentT(locale, 'bridge.hostOffline')})` : h.name)).join(', ');
const delegateDescription = (locale, hosts = [], kinds = DEFAULT_KINDS, routing = true) => [routing ? agentT(locale, 'bridge.tools.pleiad_delegate') : agentT(locale, 'bridge.routingOff.pleiad_delegate'),
  agentT(locale, 'bridge.kindsIntro'), kindList(locale, kinds),
  ...(hosts.length ? [agentT(locale, 'bridge.hosts', { hosts: hostList(locale, hosts) })] : [])].join('\n');
// pleiad_delegate の引数の定義。意味は引数ごとの description（辞書の bridge.params）に置く（ツールの説明の本文には書かない）
const delegateProps = (backends, kinds, managed, withHost) => ({ kind: { type: 'string', enum: kinds.map(k => k.id) }, task: str, title: str, backend: managed ? str : { type: 'string', enum: [...backends] }, context: str, cwd: str, model: str, effort: str, difficulty: { type: 'string', enum: ['low', 'mid', 'high'] }, isolate: { type: 'boolean' }, deadline: { type: 'integer', minimum: 1 }, pace: { type: 'string', enum: ['fast', 'free'] }, contextLimit: { type: 'integer', minimum: CONTEXT_LIMIT_MIN }, account: str, endpoint: str,
  ...(withHost ? { host: str } : {}) });
const hostTarget = (hosts, managed) => hosts.length > 0 || managed;
const paramVars = (locale, withHost) => ({
  hostCwd: withHost ? agentT(locale, 'bridge.hostText.cwd') : '',
  hostDeadline: withHost ? agentT(locale, 'bridge.hostText.deadline') : '',
  hostContextLimit: withHost ? agentT(locale, 'bridge.hostText.contextLimit') : '',
  hostPace: withHost ? agentT(locale, 'bridge.hostText.pace') : '',
  hostAccount: withHost ? agentT(locale, 'bridge.hostText.account') : '',
  endpointAccount: withHost ? agentT(locale, 'bridge.hostText.endpointAccount') : agentT(locale, 'bridge.localText.endpointAccount'),
});
// i18n-dynamic: agent:bridge.params.
const withParamDoc = (locale, props, withHost) => {
  const vars = paramVars(locale, withHost);
  return Object.fromEntries(Object.entries(props).map(([k, v]) => [k, { ...v, description: agentT(locale, `bridge.params.${k}`, vars) }]));
};
// 説明を短くした口（brief）では引数の description を付けない（短い説明と引数の定義で 1,200 バイトに収める）。意味は delegateGuide に載せる
const delegateParamGuide = (locale, props, withHost) => {
  const vars = paramVars(locale, withHost);
  return Object.keys(props).map(k => `- ${k}: ${agentT(locale, `bridge.params.${k}`, vars)}`).join('\n');
};
const usageDescription = (locale, routing, withHost) => `${routing ? agentT(locale, 'bridge.tools.pleiad_usage') : agentT(locale, 'bridge.routingOff.pleiad_usage')}${withHost ? agentT(locale, 'bridge.hostText.usage') : ''}`;
const briefDescription = (locale, withHost) => agentT(locale, 'bridge.briefDelegate', { hostArguments: withHost ? agentT(locale, 'bridge.hostText.briefArguments') : '' });
/** 今の委譲先（ホストのオンライン・オフラインと kind の一覧）の文。ツールの定義は会話のあいだ固定なので、変わったことはこの文の差で知らせる（core/prompt-freeze.mjs の watch） */
const targetsText = (locale, hosts, kinds) => [
  ...(hosts.length ? [agentT(locale, 'bridge.targets.hosts', { hosts: hostList(locale, hosts, true) })] : []),
  agentT(locale, 'bridge.targets.kinds', { kinds: kindList(locale, kinds) })].join('\n');
/**
 * 説明を短くした pleiad_delegate を返す口（url の問い合わせに付ける）。Antigravity の中継（core/agy-context-relay.mjs）だけが使う。
 * agy 1.5.23 は MCP のツールを、説明と引数の定義が小さい順に、全部のサーバーを合わせて約 57〜59 KB まで宣言し、
 * 残りは遅延の一覧にも出さずに落とす。説明が長い（引数の説明を合わせて約 6 KB）pleiad_delegate は外部 MCP が多いと最初に落ちるので、
 * agy には短い説明だけを渡し、詳しい使い方（binding の delegateGuide）は発言の前に足す
 */
export const briefUrl = url => `${url}${url.includes('?') ? '&' : '?'}brief=1`;
/**
 * ツールの定義。説明は会話の言語。名前と引数（inputSchema）は言語にも自動選択の ON / OFF にも依らない。
 * backends は backend に書けるエージェント（有効なもの。server は listBackends から渡す。id の一覧をここに持たない）
 * kinds は pleiad_delegate の kind に書ける作業の種類（設定の kinds。直せるので固定の一覧は持たない）
 * routing は委譲先の自動選択が有効か。無効なら pleiad_delegate・pleiad_usage の説明を、backend を省く使い方を言わない文にする（agentInstructions と同じ）
 * brief は pleiad_delegate の説明を短い文にする（briefUrl の口。詳しい使い方は delegateGuide で別に渡す）
 */
export const agentTools = (locale, hosts = [], backends = DEFAULT_AGENT_IDS, kinds = DEFAULT_KINDS, routing = true, managed = false, brief = false) => {
  const withHost = hostTarget(hosts, managed);
  const delegateArguments = delegateProps(backends, kinds, managed, withHost);
  return [
    // backend を省けば Pleiad が委譲先を選ぶ（core/delegation-routing.mjs）。自動選択が無効なら backend が無いとエラー（説明もそう書く）。
    // backend は無効のときも required にしない（省いたら、設定が無効だと言うエラーで導く。ホストへ任せるときはホストの設定で決まる）。
    // kind はどちらでも必須（振り分けの記録にも残す）
    // host はリモートのホストへ任せる（使えるホストがある、または管理下の構成でだけ出す。docs/specs/host.md）
    // account は backend と一緒に書き、子の登録アカウントを固定する（pleiad_usage の account の値）
    // endpoint は子を互換の接続先（pleiad_usage の endpoints の id か名前）で走らせる。account とは一緒に書けない
    // pleiad_usage の host は、別の PC（ホスト）の接続先・使用枠を読む（host の出し分けは pleiad_delegate と同じ）
    tool('pleiad_delegate', brief ? briefDescription(locale, withHost) : delegateDescription(locale, hosts, kinds, routing),
      brief ? delegateArguments : withParamDoc(locale, delegateArguments, withHost), ['kind', 'task']),
    tool('pleiad_task_status', agentT(locale, 'bridge.tools.pleiad_task_status'), { taskId: str, offset: { type: 'integer', minimum: 0 } }, ['taskId']),
    tool('pleiad_task_wait', agentT(locale, 'bridge.tools.pleiad_task_wait'), { taskId: str, seconds: { type: 'integer', minimum: 1, maximum: 30 } }, ['taskId']),
    // backend・model・effort・account は子の設定を替える（次のターンから）。contextLimit は子の自動圧縮の線（走っているターンは止めて同じ会話で続ける）。設定だけなら message を省ける
    tool('pleiad_task_send', agentT(locale, 'bridge.tools.pleiad_task_send'), { taskId: str, message: str, backend: { type: 'string', enum: [...backends] }, model: str, effort: str, account: str, contextLimit: { type: 'integer', minimum: CONTEXT_LIMIT_MIN } }, ['taskId']),
    tool('pleiad_task_cancel', agentT(locale, 'bridge.tools.pleiad_task_cancel'), { taskId: str }, ['taskId']),
    tool('pleiad_task_list', agentT(locale, 'bridge.tools.pleiad_task_list'), {}),
    tool('pleiad_usage', usageDescription(locale, routing, withHost), { backend: str, ...(withHost ? { host: str } : {}) }),
  ];
};
// 子タスクを始める・動かすツール。読み取り・計画モードの会話からは呼ばせない（core/server.mjs）。
// pleiad_usage や pleiad_task_status などの読むだけのツールは含めない
export const DELEGATING_TOOLS = ['pleiad_delegate', 'pleiad_task_send'];

// Dedicated, stable names: never remap these tools through the external-MCP hash bridge.
// routing は、委譲先の自動選択が今有効かを返す関数（server は設定を読む）。instructions とツールの説明をその時の値で作る
export function createAgentBridge({ call, hosts = () => [], backends = () => DEFAULT_AGENT_IDS, kinds = () => DEFAULT_KINDS, routing = () => true, managed = false }) {
  const bindings = new Map();
  return {
    // locale は接続した会話の言語。橋は会話ごとに開くので、instructions・ツールの説明・エラーはその会話の言語で返す。
    // token は開き直す口の値（省略なら新しく作る。形が違う・使用中なら投げる）
    open({ origin, owner, locale, token: fixed, elapsed = null }) {
      // ツールの定義（説明と引数）は、開いたときの backend・ホスト・kind・自動選択の ON / OFF のまま会話のあいだ変えない。
      // 途中で変わると、プロンプトのキャッシュと Opus 5.5 の前のターンの思考が無効になる。変わったことは liveTargets（ホストと kind）と
      // instructions（自動選択）の差から、server が次の発言の末尾の知らせとして渡す（core/prompt-freeze.mjs）
      const frozen = { backends: [...backends()], hosts: hosts().map(h => ({ ...h })), kinds: kinds().map(k => ({ ...k })), routing: routing() };
      const token = claimToken(bindings, fixed); bindings.set(token, { owner, locale, frozen, elapsed });
      return { url: origin + AGENTS_MCP_PATH, headers: { Authorization: `Bearer ${token}` },
        // instructions は今の設定の文。会話の間の固定は server が文の単位で行う（変わったときだけ知らせる）
        get instructions() { return agentInstructions(locale, frozen.backends, routing()); },
        // pleiad_delegate の説明の全文（briefUrl の口で説明を短くしたときに、発言の前に足す分）。ツールの説明と同じく固定
        get delegateGuide() {
          const withHost = hostTarget(frozen.hosts, managed);
          return `${delegateDescription(locale, frozen.hosts, frozen.kinds, frozen.routing)}\n${delegateParamGuide(locale, delegateProps(frozen.backends, frozen.kinds, managed, withHost), withHost)}`;
        },
        // 今のホスト（オンライン・オフライン）と kind の文。渡す文ではなく、変わったかを見るための値
        get liveTargets() { return targetsText(locale, hosts(), kinds()); },
        close: () => bindings.delete(token) };
    },
    async handle(req, res) {
      const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(body === undefined ? undefined : JSON.stringify(body)); };
      const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '')?.[1];
      const binding = bindings.get(token);
      if (!binding) return reply(401, { error: 'Unauthorized' });
      const { owner, locale, frozen } = binding;
      if (req.method !== 'POST') return reply(405);
      if (req.headers.origin) {
        try { if (new URL(req.headers.origin).host !== req.headers.host) return reply(403); } catch { return reply(403); }
      }
      let m;
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 256000) return reply(413); chunks.push(chunk); }
        m = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch { return reply(400, { error: 'Invalid JSON' }); }
      if (m?.jsonrpc !== '2.0' || typeof m.method !== 'string') return reply(400);
      if (m.id === undefined) return reply(202);
      let result;
      if (m.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'pleiad_agents', version: '1.0.0' } };  // instructions は systemPrompt の append だけで渡す（二重にしない）
      else if (m.method === 'ping') result = {};
      else if (m.method === 'tools/list') result = { tools: agentTools(locale, frozen.hosts, frozen.backends, frozen.kinds, frozen.routing, managed, new URL(req.url ?? '/', 'http://localhost').searchParams.get('brief') === '1') };
      else if (m.method === 'tools/call') {
        try {
          // host の引数は、今使えるホストが無くても受ける（会話の途中で設定が変わっても、説明つきの失敗にする。callAgentOp の host の分岐が理由を言う）
          // tools/call は S1/S2 の間だけ旧名（ply_delegate・ply_task_*・ply_usage）も受ける（更新をまたいで生きている子向け。legacy-name-ok）
          const calledName = resolveLegacyToolName(m.params?.name);
          const definition = agentTools(locale, [{ name: '', online: false }], backends(), kinds()).find(t => t.name === calledName);
          const args = m.params?.arguments ?? {};
          if (!definition || !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => !Object.hasOwn(definition.inputSchema.properties, k))) throw new Error(agentT(locale, 'bridge.invalidTool'));
          const data = await call(await owner(), definition.name, args, { locale });
          result = { content: [{ type: 'text', text: JSON.stringify(data) }] };
        } catch (e) { result = { isError: true, content: [{ type: 'text', text: String(e.message ?? e) }] }; }
        // 実行の予算（core/execution-budget.mjs）: 結果の末尾に経過の 1 行（JSON の本文とは別の text）
        result = withElapsed(result, binding.elapsed?.() ?? null);
      } else return reply(200, { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
      reply(200, { jsonrpc: '2.0', id: m.id, result });
    },
  };
}
