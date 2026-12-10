// agy（Antigravity CLI）に Pleiad が担当するコンテキスト（指示・Skills・外部 MCP の中継）を渡す準備。
//
// agy には会話単位で MCP やシステムプロンプトを渡す CLI 引数・env が無い。使えるのはカスタムエージェント
// （Markdown の agent.md）で、agy 1.2.7 で次を実測した（報告書 temporary/reports/mcp-auth-agents.md）:
//   - `--agent <名前>` はワークスペースの `.agents/agents/<名前>/agent.md` を探す。`--add-dir` で足した
//     ディレクトリも対象になる。絶対パスは受け付けない（「not found, falling back to default」）
//     → Pleiad の置き場に作って `--add-dir` で見せる。利用者の作業ツリーにも ~/.gemini にも書かない
//   - frontmatter の `mcpServers`（リスト）に書いた stdio の MCP は、agy の環境変数を引き継いで起動する。
//     ただし agy 1.5.20 では session/new の前に preload されず、最初の session/prompt と競り合って
//     1 ターン目（と agy を起こし直した直後のターン）のツール宣言から call_mcp_tool が落ちる。
//     `{ serverName }` で書くと <mcp_servers> のサーバー名も空になる（issue #256。2026-11-30 実測）
//     → frontmatter の mcpServers は空にし、中継は制限の有無によらず ACP の session/new・resume・load の
//       mcpServers で渡す（agy はその応答を返す前に preload を終える）。接続先とトークンは env で渡す（core/agy-context-relay.mjs）
//   - agy 1.5.21 以降、MCP のツールは `<mcp_servers>` と call_mcp_tool ではなく `mcp_<サーバー名>_<ツール名>` の
//     直接のツールとして渡る。ただしカスタムエージェント（inheritMcp: false）の session/new では、ACP の mcpServers を
//     preload しても許されず（`server pleiad_context is not allowed in this context`）ツールが 1 つも渡らない。
//     frontmatter に名前で書くと遅延の call_mcp_tool だけになり、`["名前"]`・`{ 名前: {} }` はエージェントの読み込みに失敗して
//     既定のエージェントへ落ちる（制限が消える）。同じ会話を session/resume（だめなら load）で付け直すと渡る
//     → 制限した会話は session/new の直後に resume し直す（core/backends/antigravity.mjs。1.5.22 で 2026-12-02 実測）
//   - 本文（H1 から）はシステムプロンプトに入る。MCP の initialize の instructions は入らない
//   - `inheritCustomizations: false` でネイティブの Skills と MCP が消える。`inheritMcp` で MCP だけ切り替えられる
//   - **`tools` を書かないとエージェントは書き込み系ツールを持たない**（agy 1.2.7、2026-09-20 実測）。
//     未指定の既定は send_message / view_file / read_url_content / search_web / schedule / generate_image /
//     manage_task だけで、write_to_file も run_command も replace_file_content も入らない。
//     `init` の `tools` は CLI のレジストリ全 57 個を出すので、**そこを見ても気づけない**
//     （気づける外形は入力トークンが既定エージェントの 1/4 に落ちること）。承認とは無関係で、
//     `--dangerously-skip-permissions` を付けても `permission_mode: always-proceed` のまま何も呼べない
//     → 下の TOOLS で明示する
//   - カスタムエージェントは、`inheritCustomizations: true` でもワークスペースの AGENTS.md / GEMINI.md を
//     読み込まない（既定のエージェントは読み込む）
//     → そのファイルは Pleiad が探索して発言の前に足して渡す（core/backends/antigravity.mjs。issue #107。毎ターンではなく instructionsDue の回だけ）
//   - agy 1.5.23 は MCP のツールを、説明と引数の定義（inputSchema の JSON）の大きさが小さい順に、全部のサーバーを
//     合わせて約 57〜59 KB まで宣言し、残りは直接のツールにも遅延の一覧にも出さずに落とす（制限の有無によらない。
//     サーバーを分けても枠は共有。2026-12-04 に gateway を偽装して実測）。外部 MCP が多いと、説明の長い pleiad_delegate（約 6 KB）や
//     大きい外部 MCP ツールが落ちる
//     → 中継の pleiad_agents は説明を短くした口（core/agent-bridge.mjs の briefUrl）につなぎ、詳しい使い方（delegateGuide）は発言の前に足す。
//       外部 MCP は全 AI 共通で pleiad_context 側が直接公開の予算・優先度（core/context-mcp-tools.mjs）に収め、入りきらない分は小さな汎用ツール
//       2 つ（mcp_search・mcp_call）で到達させる
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dir } from './antigravity-store.mjs';
import { docStopsNative } from './context-capabilities.mjs';
import { t, agentT } from '../i18n.mjs';
import { agyHooksFileAt } from '../hooks-plan.mjs';

export const AGENT_NAME = 'pleiad-context';
const RELAY = fileURLToPath(new URL('../agy-context-relay.mjs', import.meta.url));
const root = () => path.join(dir(), 'context');

/**
 * カスタムエージェントに渡すツール。**書かないと書き込みもコマンド実行もできない**（冒頭の実測）。
 *
 * agy 1.2.7 で確かめたこと:
 *   - `tools: "*"` は書き込み系こそ入るが、**mcpServers のツールを落とす**。pleiad_context が使えなくなるので採らない
 *   - 配列なら MCP のツールは書かなくても足される（`call_mcp_tool` / `list_resources` / `read_resource` は
 *     **書くと落ちる**。レジストリに名前が無い）
 *   - `init` が出す 57 個のうち、配列に名前を書けるのはここに並べた 22 個だけ。
 *     browser 系・`command_status` / `send_command_input` / `sed_file` / `notebook_execution` などは
 *     **名前で指定できず**、1 つでも混ぜると `unknown component: tool … not found in registry` で起動ごと失敗する
 *   - `finish` は外す。入れると応答本文に `{"toolAction":…}` の JSON が混ざる
 *
 * つまりこれが「既定のエージェントに最も近づけられる上限」で、それ以上は agy 側の都合で渡せない。
 * agy が新しいツールを足しても自動では増えない。増やすときは上の失敗の仕方に注意して実機で確かめる。
 */
const TOOLS = [
  'view_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'notebook_edit',
  'grep_search', 'find_by_name', 'list_dir',
  'run_command',
  'read_url_content', 'search_web', 'generate_image',
  'define_subagent', 'invoke_subagent', 'manage_subagents',
  'ask_question', 'ask_permission', 'ask_custom_permission',
  'manage_task', 'schedule', 'send_message', 'wait',
];

/** Pleiad 担当のコンテキストを agy に渡せない担当の組み合わせなら、その理由。渡せるなら null */
export function contextRefusal(owners = {}) {
  // かつては「カスタムエージェントは作業場所の AGENTS.md / GEMINI.md を読まない」ために、指示の担当がエージェント任せのまま
  // Skills・MCP を Pleiad にする組み合わせを断っていた。今はそのファイルを Pleiad が発言の前に足して渡す
  // （core/backends/antigravity.mjs の注入。issue #107）ので、どの組み合わせでも受ける
  return null;
}

/**
 * 会話用のエージェント定義に渡す担当（agentDefinition の owners）。名前ごとのモデルで、エージェント自身の分を
 * 止める名前があるときだけ 'ply'（指示は作業場所の指示ファイルの注入をやめる・Skills は inheritCustomizations: false）。
 * 外部 MCP を名前ごとに中継するときは inheritMcp を切らない。core/backends/antigravity.mjs と試験が同じ関数を使う
 */
export function antigravityAgentOwners(contextRuntime) {
  const baseOwners = contextRuntime?.mcp?.named ? { ...contextRuntime.owners, mcp: 'native' } : contextRuntime?.owners ?? { instruction: 'native', skill: 'native', mcp: 'native' };
  if (!contextRuntime?.docs) return baseOwners;
  const stops = docStopsNative;
  return {
    ...baseOwners,
    ...(contextRuntime.docs.instruction ? { instruction: stops(contextRuntime.docs.instruction) ? 'ply' : 'native' } : {}),
    ...(contextRuntime.docs.skill ? { skill: stops(contextRuntime.docs.skill) ? 'ply' : 'native' } : {}),
  };
}

/**
 * 作業場所の指示ファイル（AGENTS.md・GEMINI.md）を Pleiad が発言の前に足す注入（nativeInstructionEntries）を、このターンはやめるか。
 * 指示の担当が Pleiad（旧い保存）か、名前ごとのモデルで止める指示があるとき。core/backends/antigravity.mjs と試験が同じ関数を使う
 */
export function antigravitySkipsNativeInstructions(contextRuntime) {
  return contextRuntime?.docs?.instruction
    ? docStopsNative(contextRuntime.docs.instruction)
    : contextRuntime?.owners?.instruction === 'ply';
}

/**
 * ACP の session/new に渡す mcpServers（束ねた中継 1 本。agy は先頭の 1 本しか起こさないので束ねる）。接続先とトークンは env の { name, value } の配列で渡す
 * （ファイルには書かない）。何も足さないなら空
 */
export function relayMcpServers({ env = {}, contextEnabled = false, agentsEnabled = false, computerEnabled = false, browserEnabled = false, controlEnabled = false, execPath = process.execPath, electron = Boolean(process.versions.electron) } = {}) {
  const kinds = [contextEnabled && 'context', agentsEnabled && 'agents', computerEnabled && 'computer', browserEnabled && 'browser', controlEnabled && 'control'].filter(Boolean);
  if (!kinds.length) return [];
  const pairs = Object.entries({ ...env, ...(electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }).map(([name, value]) => ({ name, value: String(value) }));
  return [{ name: `pleiad_${kinds[0]}`, command: execPath, args: [RELAY, ...kinds.map(kind => `--${kind}`)], env: pairs }];
}

/** 制限した会話（ネイティブの Skills・MCP を止める）か。このときだけ agent 定義（--agent pleiad-context）を使う */
export function agyRestricted(owners = {}) {
  return owners.skill === 'ply' || owners.mcp === 'ply';
}

/** 発言の前に足す指示を、最後に送ったターンから数えて何ターン目に送り直すか（長い会話で指示が薄れるのを防ぐ安全弁） */
export const INSTRUCTIONS_RESEND_TURNS = 10;

/**
 * 発言の前に足す指示（作業場所の指示ファイル・Pleiad の指示・委譲の説明）を、このターンに足すか。hash はこのターンの指示のハッシュ（無ければ null）。
 * state は同じ agy（entry）で最後に正常に終えたターンの記録 { sessionId, hash, since }（since は送らずに終えたターンの数）。
 * 起こし直し・/compact の後の agy は entry ごと新しいので state が無い。足すのは、この agy・この会話でまだ送っていない・前に送ったものと違う・
 * 送ってから INSTRUCTIONS_RESEND_TURNS ターン目のとき
 */
export function instructionsDue(state, { sessionId, hash }) {
  if (!hash) return false;
  if (!state || state.sessionId !== sessionId || state.hash !== hash) return true;
  return state.since + 1 >= INSTRUCTIONS_RESEND_TURNS;
}

/** 正常に終えたターンの後の記録（sent はこのターンに足したか）。中断・失敗したターンでは呼ばない（次のターンは同じ判定をやり直す） */
export function instructionsSettled(state, { sessionId, hash, sent }) {
  if (sent || !hash) return { sessionId, hash: hash ?? null, since: 0 };
  return { sessionId, hash, since: (state?.since ?? 0) + 1 };
}

/** システムプロンプトに足す本文（agent.md の本文と同じ組み立て。ACP の _meta.antigravity.systemPrompt.append に渡す） */
export function systemPromptAppend({ prompt, cwd, home, locale }) {
  return [agentT(locale, 'antigravity.heading'), '', String(prompt ?? '').trim(), '', agentT(locale, 'antigravity.note', { home, cwd })].join('\n');
}

/**
 * agent.md の中身。frontmatter の値は JSON で書く（YAML としても読める）。
 * locale は会話の言語（説明・見出し・注意書きはエージェントが読むので、その言語で書く。agent 名前空間）。
 * Pleiad の中継（pleiad_context・pleiad_agents など）はここに書かず、relayMcpServers を ACP の mcpServers で渡す
 */
export function agentDefinition({ owners, prompt, cwd, home, locale }) {
  const front = [
    `name: ${AGENT_NAME}`,
    `description: ${JSON.stringify(agentT(locale, 'antigravity.description'))}`,
    'mainAgent: true',
    'subagent: false',
    'hidden: true',
    // Skills を Pleiad が持つならネイティブの Skills（と plugins・subagents）を切る。MCP は別に切り替える
    `inheritCustomizations: ${owners.skill !== 'ply'}`,
    `inheritMcp: ${owners.mcp !== 'ply'}`,
    // 中継はここに書かず ACP の mcpServers で渡す（冒頭の注。書くと 1 ターン目に preload が間に合わない）
    'mcpServers: []',
    // 書かないと書き込み系ツールが 1 つも渡らない（TOOLS のコメント）
    `tools: ${JSON.stringify(TOOLS)}`,
  ];
  const note = agentT(locale, 'antigravity.note', { home, cwd });
  return ['---', ...front, '---', '', agentT(locale, 'antigravity.heading'), '', String(prompt ?? '').trim(), '', note, ''].join('\n');
}

/**
 * 会話用のエージェントを Pleiad の置き場（<data>/antigravity/context/<pid>-<乱数>/）に書く。
 * `--add-dir <home> --agent pleiad-context` で agy に見せ、env を agy の環境変数に足す。agy が終わったら cleanup で消す。
 * computer は pleiad_computer の接続先（{ url, authorization }）。あれば 2 本目の中継を書き、env で渡す
 */
export async function prepareAgent({ owners, prompt, cwd, url, authorization, locale, context = true, restricted = false, hooks = null, computer = null, agents = null, browser = null, control = null, held = false }) {
  // 保持役に載せる agy（無停止の更新 段階 3）の置き場は held-<乱数>。持ち主はサーバーの pid ではなく、走っている agy（サーバーが入れ替わっても残る）なので、
  // 持ち主の pid での掃除（sweep）の対象にしない。会話が終わる（cleanup）か、前のサーバーが残したものを sweepHeldHomes が消す
  const name = held ? `held-${crypto.randomBytes(6).toString('hex')}` : `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const home = path.join(root(), name);
  if (held) ownHomes.add(name);
  await fs.promises.mkdir(path.join(home, '.agents'), { recursive: true, mode: 0o700 });
  // context: カスタムエージェント（agent.md）を書くか（Pleiad のコンテキストかブラウザーの指示・委譲の橋を渡すとき）。pleiad_context の中継は url があるときだけ
  if (context && restricted) {
    const file = path.join(home, '.agents', 'agents', AGENT_NAME, 'agent.md');
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(file, agentDefinition({ owners, prompt, cwd, home, locale }), { encoding: 'utf8', mode: 0o600 });
  }
  // Hooks を Pleiad がそろえる会話: 置き場の .agents/hooks.json に登録（pleiad-<id>、アダプター越し）と、ネイティブの名前ごとの
  // { enabled: false } を書く。agy は --add-dir の .agents/hooks.json も読み、同じ名前の enabled:false はスコープをまたいで止める（実機で確認。2026-09-28）。
  // アダプターは置き場の .agents/pleiad-hooks/ に置き、発火の記録（runs.jsonl）もそこに書かせる。コマンドのアダプターは絶対パスにする
  // （今の agy は置き場の hook を .agents 以外で動かし、相対パスでは見つからない。2026-11-15 実機）
  let runs = null;
  if (hooks) {
    const dir = path.join(home, '.agents', 'pleiad-hooks');
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(path.join(dir, hooks.adapter.name), hooks.adapter.text, { encoding: 'utf8', mode: 0o600 });
    await fs.promises.writeFile(path.join(home, '.agents', 'hooks.json'), `${JSON.stringify(agyHooksFileAt(hooks.file, path.join(home, '.agents')), null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    runs = path.join(dir, 'runs.jsonl');
  }
  const env = {
    ...(url ? { PLEIAD_MCP_RELAY_CONTEXT_URL: url, PLEIAD_MCP_RELAY_CONTEXT_AUTHORIZATION: authorization } : {}),
    ...(agents?.url ? { PLEIAD_MCP_RELAY_AGENTS_URL: agents.url, PLEIAD_MCP_RELAY_AGENTS_AUTHORIZATION: agents.authorization } : {}),
    ...(computer?.url ? { PLEIAD_MCP_RELAY_COMPUTER_URL: computer.url, PLEIAD_MCP_RELAY_COMPUTER_AUTHORIZATION: computer.authorization } : {}),
    ...(browser?.url ? { PLEIAD_MCP_RELAY_BROWSER_URL: browser.url, PLEIAD_MCP_RELAY_BROWSER_AUTHORIZATION: browser.authorization } : {}),
    // PLEIAD_MCP_RELAY_CONTROL_* は中継の接続先（MCP の URL）。PLEIAD_CONTROL_* は会話のシェルの pleiad CLI を同じ会話に束縛する接続情報
    ...(control?.url ? { PLEIAD_MCP_RELAY_CONTROL_URL: control.url, PLEIAD_MCP_RELAY_CONTROL_AUTHORIZATION: control.authorization, ...control.env } : {}),
    // PLEIAD_MCP_RELAY_CONTEXT_LOCALE は中継が agy へ返すエラーの言語（会話の言語。core/agy-context-relay.mjs）
    ...(locale ? { PLEIAD_MCP_RELAY_CONTEXT_LOCALE: locale } : {}),
  };
  return {
    home,
    runs,
    env,
    // 中継は制限の有無によらず session/new・resume・load の mcpServers に直に渡す（agent.md には書かない。冒頭の注）
    mcpServers: !context ? [] : relayMcpServers({ env, contextEnabled: Boolean(url), agentsEnabled: Boolean(agents?.url), computerEnabled: Boolean(computer?.url), browserEnabled: Boolean(browser?.url), controlEnabled: Boolean(control?.url) }),
    cleanup: () => { ownHomes.delete(name); fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); },
  };
}

/** 保持役に載せる agy の置き場（held-*）のうち、このプロセスが作った・付け直して引き継いだもの。掃除から外す */
const ownHomes = new Set();

/** 付け直した agy の置き場（札の home）を、このプロセスのものにする。agy が終わったら消す関数を返す（置き場が root() の held-* でなければ null） */
export function adoptHome(home) {
  const name = typeof home === 'string' ? path.basename(home) : '';
  if (!/^held-[0-9a-f]+$/.test(name) || path.resolve(path.dirname(home)) !== path.resolve(root())) return null;
  ownHomes.add(name);
  return () => { ownHomes.delete(name); fs.rmSync(path.join(root(), name), { recursive: true, force: true, maxRetries: 3 }); };
}

/**
 * 前のサーバーが残した、保持役に載せた agy の置き場（held-*）を消す。残すのは、このプロセスのもの（ownHomes）と、生きている子の札が指すもの（referenced。
 * 付け直す子の置き場）。sweep（持ち主の pid での掃除）は held-* に触れない
 */
export function sweepHeldHomes(referenced = new Set()) {
  let names = [];
  try { names = fs.readdirSync(root()); } catch { return; }
  const keep = new Set([...referenced].map(home => path.basename(String(home))));
  for (const name of names) {
    if (!name.startsWith('held-') || ownHomes.has(name) || keep.has(name)) continue;
    try { fs.rmSync(path.join(root(), name), { recursive: true, force: true }); } catch {}
  }
}

/** 前の起動が残した置き場を消す（持ち主の Pleiad が居ないものだけ）。強制終了では cleanup が走らないため */
export function sweep() {
  let names = [];
  try { names = fs.readdirSync(root()); } catch { return; }
  for (const name of names) {
    if (name.startsWith('held-')) continue;   // 保持役に載せた agy の置き場（sweepHeldHomes が消す）
    const owner = Number(/^(\d+)-/.exec(name)?.[1]);
    if (owner === process.pid) continue;
    if (Number.isInteger(owner) && owner > 0) {
      try { process.kill(owner, 0); continue; } catch (e) { if (e.code === 'EPERM') continue; }
    }
    try { fs.rmSync(path.join(root(), name), { recursive: true, force: true }); } catch {}
  }
}
