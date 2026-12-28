// 多言語対応の agent 段階。エージェント（LLM）に渡す文は会話の言語で引く。
// 会話の言語は会話を始めたときの画面の言語で決めて保存し、途中で画面の言語を変えても変えない。委譲の子は親の言語を継ぐ。
// en は以前の英語の固定文と同じ、ja は以前の日本語の文と同じ（今の利用者の挙動を変えない）。LLM は呼ばない
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { agentT, agentLocaleOf } from "../../core/i18n.mjs";
import { createAgentBridge, agentInstructions, agentTools, briefUrl } from "../../core/agent-bridge.mjs";
import { contextTools, resolveRuntime } from "../../core/context-runtime.mjs";
import { DEFAULT_SCAN } from "../../core/context-settings.mjs";
import { visualizeInstructions } from "../../core/visualize.mjs";
import { agentDefinition } from "../../core/backends/antigravity-context.mjs";
import { ATTACHMENT_LINE, attachmentLine, attachmentMessageIndex } from "../../web/timeline.mjs";
import { startServer, ROOT } from "../lib/server.mjs";
import { open, sleep } from "../lib/ws-client.mjs";

export const name = "i18n-agent";
export const title = "エージェントに渡す文（指示・ツールの説明・通知・タイトル生成）が会話の言語になる";

const JP = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const ply = (name, args) => "ply:" + JSON.stringify({ name, arguments: args });

export default async function (t) {
  // ---- agentT: 画面の言語（t）と別。会話の言語を明示して引き、持たなければ英語
  t.ok("agentT は会話の言語で引く", agentT("ja", "approval.aborted") === "中断された" && agentT("en", "approval.aborted") === "Interrupted");
  t.ok("会話の言語が無い・知らない言語なら英語", agentT(undefined, "approval.aborted") === "Interrupted" && agentT("fr", "approval.aborted") === "Interrupted");
  t.ok("agentLocaleOf は ja / en だけを通す", agentLocaleOf("ja") === "ja" && agentLocaleOf("en") === "en" && agentLocaleOf("fr") === null && agentLocaleOf(undefined) === null);
  t.ok("差し込む値の中の {{…}} や $t(…) は展開しない（依頼・結果の本文をそのまま渡す）",
    agentT("en", "title.request", { text: "{{text}} $t(approval.aborted)" }) === "Request: {{text}} $t(approval.aborted)");

  // ---- pleiad_agents の instructions とツールの説明
  const en = agentInstructions("en"), ja = agentInstructions("ja");
  t.ok("en の instructions は英語の文", en.startsWith("Pleiad delegation tools (pleiad_agents MCP): use pleiad_delegate to create a Pleiad-managed child conversation.")
    && en.endsWith("A short check can be done by the parent itself.") && !en.includes("native subagent") && en.includes("neither required nor forbidden") && !JP.test(en), en.slice(0, 80));
  t.ok("ja の instructions は日本語で、ツール名・ID の形は訳さない", ja.startsWith("Pleiad の委譲ツール（pleiad_agents MCP）") && ["pleiad_delegate", "pleiad_task_*", "pleiad-task-", "ply-task-"].every(s => ja.includes(s)), ja.slice(0, 80));
  const toolsEn = agentTools("en"), toolsJa = agentTools("ja");
  // 引数の description は会話の言語で書く。名前・型・必須・enum は言語に依らない
  const shape = schema => JSON.parse(JSON.stringify(schema, (k, v) => (k === "description" && typeof v === "string" ? undefined : v)));
  t.ok("ツールの名前と引数は言語に依らない", JSON.stringify(toolsEn.map(x => [x.name, shape(x.inputSchema)])) === JSON.stringify(toolsJa.map(x => [x.name, shape(x.inputSchema)])));
  const props = tools => tools.find(x => x.name === "pleiad_delegate").inputSchema.properties;
  t.ok("pleiad_delegate の引数は、それぞれの意味を引数の description に持つ（会話の言語）",
    Object.keys(props(toolsEn)).every(k => props(toolsEn)[k].description && props(toolsJa)[k].description && !JP.test(props(toolsEn)[k].description) && JP.test(props(toolsJa)[k].description)), Object.keys(props(toolsEn)).join());
  t.ok("en のツールの説明は英語", toolsEn.find(x => x.name === "pleiad_delegate").description.startsWith("Start a Pleiad-managed task.") && toolsEn.every(x => !JP.test(x.description)));
  // kind の 9 種類の定義と境目は、ツールの説明に会話の言語で載る（kind の値そのものは訳さない）
  t.ok("pleiad_delegate の説明に 9 種類の kind が載る", ["trivial", "mechanical", "investigate", "implement", "review", "design", "ux_change", "ux_new", "visual"]
    .every(k => toolsEn.find(x => x.name === "pleiad_delegate").description.includes(`- ${k}: `) && toolsJa.find(x => x.name === "pleiad_delegate").description.includes(`- ${k}: `)));
  t.ok("ja のツールの説明は日本語", toolsJa.every(x => JP.test(x.description)), toolsJa.map(x => x.description.slice(0, 20)).join(" / "));
  const delegateEn = toolsEn.find(x => x.name === "pleiad_delegate").description, delegateJa = toolsJa.find(x => x.name === "pleiad_delegate").description;
  const sendEn = toolsEn.find(x => x.name === "pleiad_task_send").description, sendJa = toolsJa.find(x => x.name === "pleiad_task_send").description;
  const modelJa = props(toolsJa).model.description, modelEn = props(toolsEn).model.description;
  t.ok("固定の委譲の model の説明: 一覧に無い名前はエラーではなくそのまま渡し、注意とバックエンドごとの差を書く",
    modelJa.includes("一覧に無い名前も既定には戻さずそのまま実行先へ渡し") && modelJa.includes("modelWarning") && modelJa.includes("Devin") && modelJa.includes("Antigravity")
    && modelEn.includes("passed through unchanged") && modelEn.includes("modelWarning") && modelEn.includes("Devin") && modelEn.includes("Antigravity")
    && !modelJa.includes("当たらない名前は既定に戻さずエラーにし") && !modelEn.includes("matches nothing is an error")
    && !delegateJa.includes("modelWarning") && !delegateEn.includes("modelWarning"));
  t.ok("pleiad_task_send の説明にも、モデル変更は一覧で断らず実行先が判断することが載る",
    sendJa.includes("一覧に無い名前は断らずそのまま実行先へ渡す") && sendEn.includes("not in the list is passed through unchanged"));
  for (const locale of ['ja', 'en']) {
    const edited = agentTools(locale, [], ['fake'], [{ id: 'implement', name: 'Changed', desc: 'CUSTOM_KIND_DESCRIPTION' }]).find(x => x.name === 'pleiad_delegate');
    t.ok(`${locale}: 種類を削除・書き換えると元の説明や固定の境目は残らない`, edited.description.includes('- implement: CUSTOM_KIND_DESCRIPTION')
      && !edited.description.includes('ux_change') && !edited.description.includes(agentT(locale, 'bridge.kinds.implement')));
    const kinds = ['trivial', 'mechanical', 'investigate', 'implement', 'review', 'design', 'ux_change', 'ux_new', 'visual'];
    t.ok(`${locale}: 種類の既定の説明は各 300 字以内`, kinds.every(k => agentT(locale, `bridge.kinds.${k}`).length <= 300));
  }

  // ---- 委譲先の自動選択（設定 › 委譲）が無効なときの文（Issue #29）。無効なら「backend を省くと Pleiad が選ぶ」と言わず、backend を必ず書かせる
  // 「省けば Pleiad が選ぶ」と読める言い回し（有効なときの文にだけある）
  const PICKS = { ja: /省(くと|けば)、?\s*Pleiad が|自動の選択|backend を省いた pleiad_delegate|特定の委譲先が要るときだけ/,
    en: /omit backend, Pleiad|backend is omitted, Pleiad|[Aa]utomatic selection|without backend (skips|will)|only when a specific target/ };
  // 無効のときに言うこと（backend は必須・設定で無効・省くと失敗）
  const MUST = { ja: { instructions: "委譲先の自動選択は設定で無効になっていて、Pleiad は委譲先を選ばない（backend を省くとエラーになる）。backend（fake, codex）を書いて委譲先を決める。",
    pleiad_delegate: "委譲先の自動選択は設定で無効になっていて、Pleiad は委譲先を選ばない（backend を省くとエラーになる）。" },
  en: { instructions: "Automatic delegate selection is turned off in the settings, so Pleiad does not choose the target (pleiad_delegate without backend fails). Give backend (fake, codex) to choose the target.",
    pleiad_delegate: "Automatic delegate selection is turned off in the settings, so Pleiad does not choose the target (pleiad_delegate without backend fails)." } };
  const sentences = (lng, s) => s.split(lng === "ja" ? "。" : /(?<=[.;]) /).map(x => x.trim()).filter(Boolean);
  for (const lng of ["ja", "en"]) {
    const two = ["fake", "codex"], vars = { backends: "fake, codex" };
    const byName = list => Object.fromEntries(list.map(x => [x.name, x.description]));
    const on = { instructions: agentInstructions(lng, two, true), ...byName(agentTools(lng, [], two, undefined, true)) };
    const off = { instructions: agentInstructions(lng, two, false), ...byName(agentTools(lng, [], two, undefined, false)) };
    // 有効なときの文は辞書の元のキーのまま（1 字も変えない。プロンプトのキャッシュを外さない）。引数を省いたときも有効の文
    t.ok(`${lng}: 自動選択が有効なら instructions・ツールの説明は元の文のまま`, on.instructions === agentT(lng, "bridge.instructions", vars) && agentInstructions(lng, two) === on.instructions
      && on.pleiad_delegate.startsWith(agentT(lng, "bridge.tools.pleiad_delegate") + "\n") && on.pleiad_usage === agentT(lng, "bridge.tools.pleiad_usage")
      && JSON.stringify(byName(agentTools(lng, [], two))) === JSON.stringify(byName(agentTools(lng, [], two, undefined, true)))
      && PICKS[lng].test(on.instructions) && PICKS[lng].test(on.pleiad_delegate) && PICKS[lng].test(on.pleiad_usage), on.instructions.slice(0, 120));
    const left = ["instructions", "pleiad_delegate", "pleiad_usage"].filter(k => PICKS[lng].test(off[k]));
    t.ok(`${lng}: 自動選択が無効なら「backend を省くと Pleiad が選ぶ」と読める文がどこにも無い`, left.length === 0, left.map(k => `${k}: ${PICKS[lng].exec(off[k])[0]}`).join(" / "));
    t.ok(`${lng}: 自動選択が無効なら、backend は必須で、設定で無効なので省くと失敗すると言う`, off.instructions.includes("backend") && off.pleiad_delegate.includes("backend"),
      `${off.instructions.slice(0, 200)} / ${off.pleiad_delegate.slice(0, 200)}`);
    t.ok(`${lng}: 無効の文は辞書の bridge.routingOff`, off.instructions === agentT(lng, "bridge.routingOff.instructions", vars)
      && off.pleiad_delegate.startsWith(agentT(lng, "bridge.routingOff.pleiad_delegate") + "\n") && off.pleiad_usage === agentT(lng, "bridge.routingOff.pleiad_usage"));
    // 変わるのは pleiad_delegate と pleiad_usage の説明だけ。名前・引数（backend は必須にしない。省いたらエラーの文で導く）・ほかのツールの説明・kind の一覧は同じ
    const names = Object.keys(on).filter(k => on[k] !== off[k]);
    t.ok(`${lng}: 無効で変わるのは instructions・pleiad_delegate・pleiad_usage の文だけ`, names.join() === "instructions,pleiad_delegate,pleiad_usage"
      && JSON.stringify(agentTools(lng, [], two, undefined, true).map(x => [x.name, x.inputSchema])) === JSON.stringify(agentTools(lng, [], two, undefined, false).map(x => [x.name, x.inputSchema]))
      && on.pleiad_delegate.slice(on.pleiad_delegate.indexOf("\n")) === off.pleiad_delegate.slice(off.pleiad_delegate.indexOf("\n")), names.join());
    // ホストへ任せる案内と、直した種類の一覧は無効のときも載る
    const hosted = agentTools(lng, [{ name: "studio", online: true }], two, [{ id: "implement", name: "Changed", desc: "CUSTOM_KIND_DESCRIPTION" }], false).find(x => x.name === "pleiad_delegate");
    t.ok(`${lng}: 無効のときも pleiad_delegate の説明に種類の一覧とホストの案内が載る`, hosted.description.includes("- implement: CUSTOM_KIND_DESCRIPTION")
      && hosted.description.endsWith(agentT(lng, "bridge.hosts", { hosts: "studio" })) && Object.hasOwn(hosted.inputSchema.properties, "host"));
    // 固定の委譲で、段の候補にアカウントが 1 つも無いときの返し: 無効なら「backend を省いて頼む」と言わない
    const tiersOn = agentT(lng, "delegation.accountNotInTiers", { agent: "Claude" }), tiersOff = agentT(lng, "delegation.accountNotInTiersRoutingOff", { agent: "Claude" });
    t.ok(`${lng}: account_not_in_tiers の返しは、無効なら backend を省くように言わない`, tiersOff.startsWith("account_not_in_tiers: ") && tiersOff.includes("Claude")
      && !/backend を省|Omit backend|自動の選択|automatic selection/.test(tiersOff) && (lng === "en" ? tiersOff.includes("candidates") : tiersOff.includes("候補")), tiersOff);
  }

  // ---- host の入力欄と説明の出し分け（#1636）。入力の定義に無い host を説明しない
  const HOST_MENTION = /\bhosts?\b|ホスト|別の\s*PC|another PC/i;
  const toolText = tool => [tool.description, ...Object.values(tool.inputSchema.properties).map(p => p.description ?? "")].join("\n");
  for (const lng of ["ja", "en"]) {
    for (const routing of [true, false]) {
      for (const brief of [false, true]) {
        const tools = agentTools(lng, [], ["fake", "codex"], undefined, routing, false, brief);
        const delegate = tools.find(x => x.name === "pleiad_delegate"), usage = tools.find(x => x.name === "pleiad_usage");
        const text = `${toolText(delegate)}\n${toolText(usage)}`;
        t.ok(`${lng}: routing ${routing}・brief ${brief} で host が無ければ、入力欄と説明のどこにも host が無い`,
          !Object.hasOwn(delegate.inputSchema.properties, "host") && !Object.hasOwn(usage.inputSchema.properties, "host") && !HOST_MENTION.test(text),
          text.match(HOST_MENTION)?.[0] ?? (Object.hasOwn(delegate.inputSchema.properties, "host") || Object.hasOwn(usage.inputSchema.properties, "host") ? "host schema" : ""));
      }
      const noHostBridge = createAgentBridge({ call: async () => ({}), hosts: () => [], backends: () => ["fake", "codex"], routing: () => routing });
      const noHost = noHostBridge.open({ origin: "http://localhost", owner: () => "owner", locale: lng });
      t.ok(`${lng}: routing ${routing} で host が無ければ delegateGuide にも host が無い`, !HOST_MENTION.test(noHost.delegateGuide), noHost.delegateGuide.match(HOST_MENTION)?.[0]);
      noHost.close();

      const hosted = agentTools(lng, [{ name: "studio", online: true }], ["fake", "codex"], undefined, routing);
      const delegate = hosted.find(x => x.name === "pleiad_delegate"), usage = hosted.find(x => x.name === "pleiad_usage");
      const params = delegate.inputSchema.properties;
      t.ok(`${lng}: routing ${routing} で host があれば、入力欄と今までの host の説明がそろう`,
        Object.hasOwn(params, "host") && Object.hasOwn(usage.inputSchema.properties, "host")
        && params.cwd.description.endsWith(agentT(lng, "bridge.hostText.cwd"))
        && params.deadline.description.endsWith(agentT(lng, "bridge.hostText.deadline"))
        && params.contextLimit.description.endsWith(agentT(lng, "bridge.hostText.contextLimit"))
        && params.pace.description.endsWith(agentT(lng, "bridge.hostText.pace"))
        && params.account.description.includes(agentT(lng, "bridge.hostText.account"))
        && params.endpoint.description.includes(agentT(lng, "bridge.hostText.endpointAccount"))
        && usage.description.endsWith(agentT(lng, "bridge.hostText.usage")),
        [params.cwd.description, params.deadline.description, params.contextLimit.description, params.pace.description, params.account.description, params.endpoint.description, usage.description].join(" / "));
      const briefed = agentTools(lng, [{ name: "studio", online: true }], ["fake", "codex"], undefined, routing, false, true).find(x => x.name === "pleiad_delegate");
      t.ok(`${lng}: routing ${routing} で host があれば、短い説明にも host の例が残る`,
        Object.hasOwn(briefed.inputSchema.properties, "host") && briefed.description.includes(agentT(lng, "bridge.hostText.briefArguments")), briefed.description);

      const managed = agentTools(lng, [], ["fake", "codex"], undefined, routing, true);
      const managedDelegate = managed.find(x => x.name === "pleiad_delegate"), managedUsage = managed.find(x => x.name === "pleiad_usage");
      t.ok(`${lng}: routing ${routing} で managed ならホストの一覧が無くても、host の入力欄と説明がそろう`,
        Object.hasOwn(managedDelegate.inputSchema.properties, "host") && Object.hasOwn(managedUsage.inputSchema.properties, "host")
        && managedDelegate.inputSchema.properties.cwd.description.endsWith(agentT(lng, "bridge.hostText.cwd"))
        && managedUsage.description.endsWith(agentT(lng, "bridge.hostText.usage")), managedDelegate.inputSchema.properties.cwd.description);

      const hostBridge = createAgentBridge({ call: async () => ({}), hosts: () => [{ name: "studio", online: true }], backends: () => ["fake", "codex"], routing: () => routing });
      const withHost = hostBridge.open({ origin: "http://localhost", owner: () => "owner", locale: lng });
      t.ok(`${lng}: routing ${routing} で host があれば delegateGuide にも今までの host の説明が出る`,
        withHost.delegateGuide.includes(`- cwd: `) && withHost.delegateGuide.includes(agentT(lng, "bridge.hostText.cwd"))
        && withHost.delegateGuide.includes(agentT(lng, "bridge.hostText.account")) && withHost.delegateGuide.includes(agentT(lng, "bridge.hostText.endpointAccount")),
        withHost.delegateGuide.slice(0, 200));
      withHost.close();
    }
  }

  // 橋は会話ごとに開く。接続した会話の言語で instructions・一覧・エラーを返す
  const bridge = createAgentBridge({ call: async (_owner, _name, _args, { locale } = {}) => { throw new Error(agentT(locale, "delegation.notRunning")); } });
  const server = http.createServer(bridge.handle);
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const rpc = async (c, method, params = {}) => (await (await fetch(c.url, { method: "POST", headers: { ...c.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
    for (const [lng, check] of [["en", s => !JP.test(s)], ["ja", s => JP.test(s)]]) {
      const c = bridge.open({ origin, owner: () => "owner", locale: lng });
      const init = await rpc(c, "initialize");
      const list = await rpc(c, "tools/list");
      const bad = await rpc(c, "tools/call", { name: "nope", arguments: {} });
      const failed = await rpc(c, "tools/call", { name: "pleiad_task_list", arguments: {} });
      t.ok(`${lng} の会話の橋: instructions・ツールの説明・エラーがその言語`, c.instructions === agentInstructions(lng) && init.instructions === undefined
        && list.tools.every(x => check(x.description)) && bad.content[0].text === agentT(lng, "bridge.invalidTool") && failed.content[0].text === agentT(lng, "delegation.notRunning"),
        `${bad.content[0].text} / ${failed.content[0].text}`);
      c.close();
    }
  } finally { server.closeAllConnections(); await new Promise(r => server.close(r)); }

  // 委譲先の自動選択を会話の途中で切り替える: 開いたままの橋の instructions と tools/list が、読んだ時の設定の文になる。戻すと元の文と同じバイト列
  let routingOn = true;
  const switching = createAgentBridge({ call: async () => ({}), backends: () => ["fake", "codex"], routing: () => routingOn });
  const switchServer = http.createServer(switching.handle);
  await new Promise(r => switchServer.listen(0, "127.0.0.1", r));
  try {
    const origin = `http://127.0.0.1:${switchServer.address().port}`;
    const list = async c => (await (await fetch(c.url, { method: "POST", headers: { ...c.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).json()).result.tools;
    const texts = async c => { const tools = await list(c); return JSON.stringify([...["pleiad_delegate", "pleiad_usage"].map(n => tools.find(x => x.name === n).description), tools.map(x => x.inputSchema)]); };
    const expected = (lng, on) => { const tools = agentTools(lng, [], ["fake", "codex"], undefined, on);
      return JSON.stringify([...["pleiad_delegate", "pleiad_usage"].map(n => tools.find(x => x.name === n).description), tools.map(x => x.inputSchema)]); };
    for (const lng of ["ja", "en"]) {
      routingOn = true;
      const c = switching.open({ origin, owner: () => "owner", locale: lng });
      const first = await texts(c);
      routingOn = false;
      // ツールの定義は橋を開いた時に固定する（途中で変わるとプロンプトのキャッシュと前のターンの思考が捨てられる）。instructions は読むたびに橋から引く
      // （サーバーが会話の最初の文に固定して渡し、変わったことは次の発言の末尾の知らせにする。core/prompt-freeze.mjs）
      const off = await texts(c);
      const liveOff = c.instructions;
      routingOn = true;
      const back = await texts(c);
      t.ok(`${lng} の会話の橋: 自動選択を途中で無効にしても、ツールの定義は開いた時のまま（1 バイトも変わらない）`, first === expected(lng, true) && off === first && back === first,
        JSON.parse(off)[0].slice(0, 160));
      t.ok(`${lng} の会話の橋: instructions は読んだ時の設定の文で、戻すと元の文と同じ`, liveOff === agentInstructions(lng, ["fake", "codex"], false) && c.instructions === agentInstructions(lng, ["fake", "codex"], true));
      routingOn = false;
      const reopened = switching.open({ origin, owner: () => "owner", locale: lng });
      t.ok(`${lng} の会話の橋: 開き直した橋は今の設定の文で固定する`, await texts(reopened) === expected(lng, false));
      routingOn = true;
      reopened.close();
      c.close();
    }
    // Antigravity の中継の口（briefUrl）: pleiad_delegate の説明だけ短い文になり、全文は delegateGuide で発言の前に足す。
    // agy 1.5.23 は MCP のツールを、説明と引数の定義が小さい順に全部のサーバーを合わせて約 57〜59 KB まで宣言し、残りは落とす。
    // 外部 MCP が多いと 2 KB 前後で切れるので、短い pleiad_delegate は 1,200 バイト以内に保つ（ホストあり・自動選択の ON / OFF のどれでも）
    const bytes = x => Buffer.byteLength(x.description) + Buffer.byteLength(JSON.stringify(x.inputSchema));
    for (const lng of ["ja", "en"]) {
      routingOn = true;
      const c = switching.open({ origin, owner: () => "owner", locale: lng });
      const full = await list(c), brief = await list({ ...c, url: briefUrl(c.url) });
      const delegate = tools => tools.find(x => x.name === "pleiad_delegate");
      const plain = schema => JSON.parse(JSON.stringify(schema, (k, v) => (k === "description" && typeof v === "string" ? undefined : v)));
      t.ok(`${lng}: 短い口の pleiad_delegate は短い説明で、引数は説明を除いて同じ、ほかのツールは同じ`, delegate(brief).description === agentT(lng, "bridge.briefDelegate", { hostArguments: "" })
        && JSON.stringify(brief.map(x => [x.name, plain(x.inputSchema)])) === JSON.stringify(full.map(x => [x.name, plain(x.inputSchema)]))
        && Object.values(delegate(brief).inputSchema.properties).every(p => p.description === undefined)
        && JSON.stringify(brief.filter(x => x.name !== "pleiad_delegate")) === JSON.stringify(full.filter(x => x.name !== "pleiad_delegate")), delegate(brief).description.slice(0, 80));
      t.ok(`${lng}: delegateGuide は pleiad_delegate の説明の全文（kind の一覧を含む）に、引数ごとの説明を続けたもの`, c.delegateGuide.startsWith(delegate(full).description + "\n") && c.delegateGuide.includes("- investigate: ")
        && Object.entries(delegate(full).inputSchema.properties).every(([k, p]) => c.delegateGuide.includes(`- ${k}: ${p.description}`)));
      const sizes = [true, false].map(on => bytes(agentTools(lng, [{ name: "studio", online: true }], ["claude", "codex", "antigravity", "opencode", "devin", "grok", "pleiad-agent"], undefined, on, false, true).find(x => x.name === "pleiad_delegate")));
      t.ok(`${lng}: 短い pleiad_delegate は説明と引数の定義を合わせて 1,200 バイト以内`, sizes.every(n => n <= 1200), sizes.join(", "));
      c.close();
    }
    // 無効の設定で始めた会話は、初めから無効の文
    routingOn = false;
    const started = switching.open({ origin, owner: () => "owner", locale: "ja" });
    t.ok("自動選択が無効の設定で開いた橋は、初めから無効の文", await texts(started) === expected("ja", false));
    started.close();
  } finally { switchServer.closeAllConnections(); await new Promise(r => switchServer.close(r)); }

  // ---- pleiad_context: 指示の前置き・Skills の案内・ツールの説明・返り
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ply-agent-i18n-"));
  try {
    const cwd = path.join(tmp, "repo");
    await fs.mkdir(path.join(cwd, ".git"), { recursive: true });
    await fs.writeFile(path.join(cwd, "AGENTS.md"), "ROOT_SENTINEL");
    await fs.mkdir(path.join(cwd, ".agents/skills/demo"), { recursive: true });
    await fs.writeFile(path.join(cwd, ".agents/skills/demo/SKILL.md"), "---\nname: demo\ndescription: demo skill\n---\nDEMO_BODY");
    const policy = { version: 1, cwd, owners: { instruction: "ply", skill: "ply", mcp: "native" }, user: { ...DEFAULT_SCAN, sources: [] }, directory: { ...DEFAULT_SCAN, sources: ["common"] } };
    for (const lng of ["en", "ja"]) {
      const runtime = await resolveRuntime(policy, { locale: lng });
      const helpers = contextTools(runtime);
      const skillId = runtime.skills[0]?.id;
      const first = (await helpers.call("load_skill", { id: skillId })).content[0].text;
      const again = (await helpers.call("load_skill", { id: skillId })).content[0].text;
      const bad = await helpers.call("instructions_for_path", { id: "relative/path" }).then(() => "", e => e.message);
      if (lng === "en") {
        t.ok("en: 指示の前置き・Skills の案内・ツールの説明は以前の英語", runtime.prompt.startsWith(`Instructions from ${path.join(cwd, "AGENTS.md")} (scope: `)
          && helpers.prompt.includes("Available Skills. The full text is available by passing the id to pleiad_context load_skill:\n- demo: demo skill (id: ")
          && helpers.prompt.includes("Before reading or editing a file under a descendant directory, call the pleiad_context instructions_for_path tool")
          && helpers.tools.every(x => !JP.test(x.description)), helpers.prompt.slice(0, 200));
        t.ok("en: load_skill の返り・渡し済みの一行・エラー", first.startsWith("Skill directory: ") && first.includes("DEMO_BODY")
          && again.startsWith("Already provided in this conversation: Skill demo (scope: directory ") && bad === "Specify an absolute path.", `${again} / ${bad}`);
      } else {
        t.ok("ja: 指示の前置き・Skills の案内・ツールの説明は日本語", runtime.prompt.startsWith(`${path.join(cwd, "AGENTS.md")} の指示（適用範囲: `)
          && helpers.prompt.includes("Skills") && helpers.prompt.includes("- demo: demo skill（id: ")
          && helpers.prompt.includes("instructions_for_path ツールを呼ぶこと") && helpers.tools.every(x => JP.test(x.description)), helpers.prompt.slice(0, 200));
        t.ok("ja: load_skill の返り・渡し済みの一行・エラー", first.startsWith("Skill のディレクトリ: ") && first.includes("DEMO_BODY")
          && again.startsWith("この会話で渡し済み: Skill「demo」（適用範囲: ディレクトリ ") && bad === "絶対パスを指定してください", `${again} / ${bad}`);
      }
    }
  } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => {}); }

  // ---- Visualize の案内・agy のエージェント定義
  const vizEn = visualizeInstructions("en"), vizJa = visualizeInstructions("ja");
  const skillFile = (await fs.readFile(path.join(ROOT, "skills/visualize/SKILL.md"), "utf8")).replace(/^---[\s\S]*?---\s*/, "");
  const native = [...vizEn.matchAll(/`([^`]*visualize[^`]*)`/g)].map(m => m[1]).find(s => /[\uE000-\uF8FF]/.test(s));
  t.ok("Visualize の案内: en は SKILL.md の本文、ja は日本語で、参照の形式（特殊な印を含む）は同じ", vizEn === skillFile && vizEn.startsWith("# Visualize in Pleiad")
    && vizJa.startsWith("# Pleiad での可視化") && Boolean(native) && vizJa.includes(native) && visualizeInstructions(undefined) === vizEn);
  const defEn = agentDefinition({ owners: { instruction: "ply", skill: "ply", mcp: "ply" }, prompt: "P", cwd: "C:/w", home: "C:/h", locale: "en" });
  const defJa = agentDefinition({ owners: { instruction: "ply", skill: "ply", mcp: "ply" }, prompt: "P", cwd: "C:/w", home: "C:/h", locale: "ja" });
  t.ok("agy のエージェント定義の説明・見出し・注意書きが会話の言語", defEn.includes("# Pleiad context") && defEn.includes("Pleiad created this agent definition in C:/h.") && /description: "An agent/.test(defEn)
    && defJa.includes("# Pleiad のコンテキスト") && defJa.includes("Pleiad はこのエージェント定義を C:/h に作った。") && /description: "Pleiad がこの会話のために作ったエージェント/.test(defJa));

  // ---- タイトル生成のプロンプト（claude・codex は LLM を呼ぶので文だけを見る）
  for (const backend of ["claude", "codex", "internal"]) {
    const ja = agentT("ja", "title." + backend), en = agentT("en", "title." + backend);
    t.ok(backend + ": 一覧の題は会話の言語で短く、日本語は20文字以内、英語は50文字以内の1行",
      ja.includes("短い日本語のタイトル（20文字以内）だけを返") && en.includes("one short English title of at most 50 characters on one line"));
    t.ok(backend + ": 題だけを返し、前置き・見出しは付けないと言い切る（モデルが前置きを書かないように）",
      ja.includes("タイトルそのものの1行") && ja.includes("前置き・見出し") && en.includes("must be the title itself") && en.includes("no preamble"));
    if (backend !== "claude") t.ok(backend + ": タイトル生成はツールを使わない", ja.includes("ツールは使わず") && en.includes("Do not use tools"));
  }
  const dryJa = agentT("ja", "routine.dryRunNote"), dryEn = agentT("en", "routine.dryRunNote");
  t.ok("ルーティンの試しの実行は、実行内容と結果を会話に返すよう求める",
    dryJa.includes("何をするか") && dryJa.includes("結果を、この会話の返事") && dryEn.includes("Reply in this conversation") && dryEn.includes("would do") && dryEn.includes("results"));

  // ---- 添付の印（web/timeline.mjs）。付けるのは会話の言語、読み戻しはどちらも
  t.ok("添付の印は会話の言語で付け、どちらの印も読み戻す", attachmentLine("ja", "C:/a.png") === "[添付] C:/a.png" && attachmentLine("en", "C:/a.png") === "[Attachment] C:/a.png"
    && ATTACHMENT_LINE.exec("[Attachment] C:/a.png")?.[1] === "C:/a.png" && ATTACHMENT_LINE.exec("[添付] C:/a.png")?.[1] === "C:/a.png"
    && attachmentMessageIndex([{ role: "user", text: "see\n\n[Attachment] C:/a.png" }], { by: "human", path: "C:/a.png" }) === 0);

  // ---- サーバー（fake）: 会話の言語の決め方・保存・継承、完了通知・タイトル・承認の拒否の理由
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "ply-agent-locale-"));
  // 強制（PLEIAD_LOCALE）を外し、設定の locale で画面の言語を切り替える
  const srv = await startServer({ dataDir: scratch, env: { PLEIAD_BACKENDS: "fake", PLEIAD_LOCALE: "", PLEIAD_SYSTEM_LOCALE: "en-US" } });
  const c = await open({ port: srv.port, token: srv.token, onEvent: async (ev, api) => {
    if (ev.type === "permission") await api.cmd("resolvePermission", { id: ev.id, allow: false, messageKey: "userDenied" }).catch(() => {});
  } });
  const sessions = async () => await c.cmd("listSessions");
  const rowOf = async id => (await sessions()).find(s => s.id === id);
  const awaitTasks = async fn => {
    const deadline = Date.now() + 60_000;
    let rows;
    while (Date.now() < deadline) { rows = await c.cmd("agentTasks"); if (fn(rows)) return rows; await sleep(50); }
    throw new Error("task timeout: " + JSON.stringify(rows));
  };
  const said = turn => turn.events.filter(e => e.type === "text.delta").map(e => e.text).join("");
  const idle = async id => { for (let i = 0; i < 200; i++) { if (!(await c.cmd("running")).turns.some(r => r.sessionId === id)) return; await sleep(50); } };
  try {
    // 英語の画面で始めた会話
    await c.cmd("setPref", { key: "locale", value: "en" });
    const enTurn = await c.runTurn({ backend: "fake", cwd: ROOT, prompt: ply("pleiad_delegate", { kind: "mechanical", backend: "fake", task: "echo:EN_CHILD" }) });
    const enId = enTurn.sessionId;
    let rows = await awaitTasks(rows => rows.some(r => r.parentSessionId === enId && r.notification === "sent"));
    const enChild = rows.find(r => r.parentSessionId === enId);
    await idle(enId);
    t.ok("会話を始めたときの画面の言語（en）を会話に保存する", (await rowOf(enId))?.agentLocale === "en");
    t.ok("委譲の子の会話は親の会話の言語を継ぐ", (await rowOf(enChild.sessionId))?.agentLocale === "en");
    const enNotice = (await c.cmd("loadSession", { sessionId: enId })).messages.find(m => m.internalTaskNotice);
    t.ok("en の会話の完了通知は英語（人間の発言とは本文のハッシュで見分ける）", enNotice?.text.startsWith(`[Pleiad task completion notice / ${enChild.taskId}]\nWhat happened (in order):\n- the child's run ended: completed\nNow: the child is not running.\nBackend: fake\nStatus: completed\nTask: echo:EN_CHILD (read the full text with pleiad_task_status)\n`)
      , enNotice?.text);
    const enTitle = await c.cmd("suggestTitle", { sessionId: enId });
    t.ok("en の会話のタイトル生成に渡す見出しは英語", enTitle.title.startsWith("Request:"), enTitle.title);

    // 画面を日本語に変えても、進行中の英語の会話への文は英語のまま
    await c.cmd("setPref", { key: "locale", value: "ja" });
    const enStatus = await c.runTurn({ sessionId: enId, prompt: ply("pleiad_task_status", { taskId: "ply-task-unknown" }) });
    const enError = enStatus.events.find(e => e.type === "tool.result")?.text;
    t.ok("画面の言語を変えても、進行中の会話への文は変えない", enError === "This Pleiad task was not created by this conversation." && (await rowOf(enId))?.agentLocale === "en", enError);
    const enDenied = await c.runTurn({ sessionId: enId, prompt: "ask" });
    t.ok("承認の拒否の理由は会話の言語（画面は印だけを送る）", said(enDenied).endsWith("The user denied it"), said(enDenied));

    // 日本語の画面で始めた会話
    const jaTurn = await c.runTurn({ backend: "fake", cwd: ROOT, prompt: ply("pleiad_delegate", { kind: "mechanical", backend: "fake", task: "echo:JA_CHILD" }) });
    const jaId = jaTurn.sessionId;
    rows = await awaitTasks(rows => rows.some(r => r.parentSessionId === jaId && r.notification === "sent"));
    const jaChild = rows.find(r => r.parentSessionId === jaId);
    await idle(jaId);
    t.ok("ja の画面で始めた会話は ja", (await rowOf(jaId))?.agentLocale === "ja" && (await rowOf(jaChild.sessionId))?.agentLocale === "ja");
    const jaNotice = (await c.cmd("loadSession", { sessionId: jaId })).messages.find(m => m.internalTaskNotice);
    t.ok("ja の会話の完了通知は日本語の文（件名と pleiad_task_status の案内）", jaNotice?.text.startsWith(`[Pleiad タスク完了通知 / ${jaChild.taskId}]\nこれまでの出来事（起きた順）:\n- 子の回が終わりました：完了しました\n今の状態：子は動いていません。\n実行先: fake\n状態: completed\n依頼: echo:JA_CHILD（全文は pleiad_task_status で読めます）\n結果（子エージェントの報告）:\nJA_CHILD\n`)
      , jaNotice?.text);
    t.ok("ja の会話のタイトル生成に渡す見出しは日本語", (await c.cmd("suggestTitle", { sessionId: jaId })).title.startsWith("依頼:"));
    const jaDenied = await c.runTurn({ sessionId: jaId, prompt: "ask" });
    t.ok("ja の会話の拒否の理由は以前の文", said(jaDenied).endsWith("ユーザーが拒否した"), said(jaDenied));

    // 先に作っただけの会話（未送信）は、最初に送ったときの画面の言語で決まる
    await c.cmd("setPref", { key: "locale", value: "en" });
    const created = await c.cmd("newSession", { backend: "fake", cwd: ROOT });
    const unsentId = created?.sessionId ?? created?.id;
    t.ok("作っただけの会話はまだ言語を持たない", Boolean(unsentId) && (await rowOf(unsentId))?.agentLocale === null, JSON.stringify(created));
    await c.cmd("setPref", { key: "locale", value: "ja" });
    await c.runTurn({ sessionId: unsentId, prompt: "echo:hello" });
    t.ok("最初に動かしたときの画面の言語で決めて保存する", (await rowOf(unsentId))?.agentLocale === "ja");
  } finally {
    c.close();
    await srv.stop();
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
