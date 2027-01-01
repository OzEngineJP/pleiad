// 会話・候補ごとに選べる自動圧縮の線（コンテキスト）の計算。
//   - core/compaction-settings.mjs: 検証・モデルの長さへの丸め・Claude の窓（線 + 33,000）・bot の組み立て直しの線（線 − 5 万。選んでいなければ BOT_REBUILD_TOKENS）
//   - core/backends/claude-models.mjs: 一覧の行のモデルの長さ（"with 1M context" の説明・値の [1m]）
//   - core/bots/routing.mjs・core/delegation-routing.mjs: 候補ごとの線（contexts）の丸め・引き継ぎ
//   - web/context-limit.mjs: 行に渡す形（既定・自動で管理・長さ不明）とメーターの分母
import { AUTO_COMPACT_WINDOW_ENV, BOT_CONTEXT_LIMIT_DEFAULT, CONTEXT_LIMIT_MIN, CONTEXT_LIMIT_UNKNOWN_CAP,
  botContextLimit, botRebuildTokens, contextLimitWindow, delegatedCompactPlan, turnCompactLimit, delegatedCompactWindow,
  effectiveContextLimit, validContextLimit, widenedContextLimit } from '../../core/compaction-settings.mjs';
import { contextTokensOf, tokensFromSize } from '../../core/backends/claude-models.mjs';
import { botCandidateContext, validateBotRouting } from '../../core/bots/routing.mjs';
import { contextLimitFor, pruneContexts } from '../../core/delegation-routing.mjs';
import { BOT_CONTEXT_DEFAULT, contextRange, contextTarget, meterLine, modelContextTokens, withContext } from '../../web/context-limit.mjs';

export const name = 'context-limit';
export const title = 'コンテキスト（自動圧縮の線）: 検証・丸め・Claude の窓・bot の線・候補ごとの値・メーターの分母';

export default async function (t) {
  // ---- 検証と丸め ----
  t.ok('線は 70,000 以上 1,000 万以下の整数だけ受ける', validContextLimit(70_000) && validContextLimit(10_000_000) && validContextLimit(123_457)
    && !validContextLimit(69_999) && !validContextLimit(10_000_001) && !validContextLimit(200_000.5) && !validContextLimit('200000') && !validContextLimit(null));
  t.ok('選んでいなければ null（今までの値のまま）', effectiveContextLimit(null, 1_000_000) === null && effectiveContextLimit(50_000, 1_000_000) === null);
  t.ok('モデルの長さを超える線は、その長さに丸める', effectiveContextLimit(900_000, 200_000) === 200_000 && effectiveContextLimit(150_000, 200_000) === 150_000);
  t.ok('モデルの長さが分からなければ 40 万に丸める', effectiveContextLimit(900_000, null) === CONTEXT_LIMIT_UNKNOWN_CAP && effectiveContextLimit(300_000, null) === 300_000);

  // ---- 空回りで広げた線（widenedContextLimit） ----
  // モデルの長さ 600 万・今の線 550 万・固定の部分 7 万: 空きを 2 倍にすると 1093 万で保存の上限（1000 万）を超える。
  // 倍にした値をそのまま effectiveContextLimit に渡すと null になり、setChildLine が線を消していた。先に cap で丸める
  const longModel = 6_000_000, longCap = effectiveContextLimit(10_000_000, longModel);
  const doubled = 70_000 + (5_500_000 - 70_000) * 2;
  t.ok('（再現）倍にした値は保存の上限を超え、そのまま effectiveContextLimit に渡すと null になる', doubled === 10_930_000 && effectiveContextLimit(doubled, longModel) === null);
  const widened = widenedContextLimit({ line: 5_500_000, base: 70_000, headroom: 100_000, cap: longCap });
  t.ok('倍にした値が上限を超えても、cap（モデルの長さ 600 万）に丸めた有効な線になる（null にならない）', widened === longModel && validContextLimit(widened));
  t.ok('普通は 固定の部分 + 空き × 2 に広げる（17 万 → 7 万 + 10 万 × 2 = 27 万）', widenedContextLimit({ line: 170_000, base: 70_000, headroom: 100_000, cap: 1_000_000 }) === 270_000);
  t.ok('今の線が空きより狭いときは設定の空きを下限にする（8 万 → 7 万 + 10 万 × 2 = 27 万）', widenedContextLimit({ line: 80_000, base: 70_000, headroom: 100_000, cap: 1_000_000 }) === 270_000);
  t.ok('続けて広げるたびに空きを 2 倍にし、cap で止まる（27 万 → 7 万 + 20 万 × 2 = 47 万 → 40 万）', widenedContextLimit({ line: 270_000, base: 70_000, headroom: 100_000, cap: 1_000_000 }) === 470_000
    && widenedContextLimit({ line: 270_000, base: 70_000, headroom: 100_000, cap: 400_000 }) === 400_000);

  // ---- Claude の窓 ----
  t.ok('Claude の窓 = 線 + 33,000（CLI の閾値は窓 − 33,000）', contextLimitWindow(200_000, 1_000_000, {}) === 233_000 && contextLimitWindow(500_001, 1_000_000, {}) === 533_001,
    String(contextLimitWindow(200_000, 1_000_000, {})));
  t.ok('Claude の窓は環境変数に入れるまで数で持つ', typeof contextLimitWindow(200_000, 1_000_000, {}) === 'number'
    && typeof delegatedCompactWindow(170_000, {}) === 'number' && typeof delegatedCompactPlan({ delegatedHeadroom: 100_000 }, { tokens: 80_000 }, {})?.window === 'number'
    && typeof contextLimitWindow(BOT_CONTEXT_LIMIT_DEFAULT, 1_000_000, {}) === 'number');
  for (const [id, form] of [['codex', 'token'], ['grok', 'percent']]) {
    const backend = { id, capabilities: { autoCompactWindow: form } };
    let reads = 0;
    const read = async () => { reads++; return 1_000_000; };
    const env = { [AUTO_COMPACT_WINDOW_ENV]: '150000' };
    const selected = await turnCompactLimit(backend, 990_000, { readListed: read, meta: { contextWindow: { windowTokens: 1_000_000 } } }, env);
    const bot = await turnCompactLimit(backend, BOT_CONTEXT_LIMIT_DEFAULT, { readListed: read, meta: { contextWindow: { windowTokens: 1_000_000 } } }, env);
    const child = delegatedCompactPlan({ delegatedHeadroom: 100_000 }, { tokens: 890_000 }, env, backend);
    t.ok(id + ' の bot と委譲先の閾値も Claude の設定で変わらない', bot === 500_000 && child?.threshold === 990_000);
    t.ok(id + ' は Claude の環境変数に関係なく選択値を使い、モデル一覧を待たない', selected === 990_000 && reads === 0, JSON.stringify({ selected, reads }));
  }
  const codexBackend = { id: 'codex', capabilities: { autoCompactWindow: 'token' } };
  const codexLimit = (line, windowTokens, declared) => turnCompactLimit(codexBackend, line, {
    meta: { contextWindow: { windowTokens }, compatEndpoint: declared ? 'test' : null },
    endpointRow: async () => ({ options: { contextTokens: declared } }),
    readListed: () => { throw new Error('unexpected model lookup'); },
  });
  t.ok('Codex は測った窓以上の線を渡さない', await codexLimit(990_000, 400_000) === null && await codexLimit(400_000, 400_000) === null);
  t.ok('Codex は互換の接続先の長さを優先する', await codexLimit(300_000, 400_000, 200_000) === null);
  t.ok('Codex は長さが不明なら 40 万未満の線だけを渡す', await codexLimit(990_000) === null && await codexLimit(150_000) === 150_000);
  {
    const listed = async () => ({ roles: { main: 'a' }, options: {}, modelInfo: { a: { context: 128_000 }, b: { context: 1_000_000 } } });
    const args = { meta: { compatEndpoint: 'test', contextWindow: { windowTokens: 258_400 } }, endpointRow: listed, readListed: async () => undefined };
    t.ok('Codex は設定に長さが無ければ、接続先の一覧の長さ（使うモデルの分）で線を決める',
      await turnCompactLimit(codexBackend, 150_000, { ...args, model: 'a' }) === null && await turnCompactLimit(codexBackend, 500_000, { ...args, model: 'b' }) === 500_000);
    // 窓を受け取るエージェントの CLI には一覧の長さを渡していないので、一覧の長さを理由に窓を外さない
    t.ok('Claude の窓は一覧の長さで外れない', await turnCompactLimit({ id: 'claude', capabilities: { autoCompactWindow: true } }, 150_000,
      { ...args, meta: { compatEndpoint: 'test', contextWindow: { windowTokens: 200_000 } } }, {}) === 183_000);
  }
  t.ok('線がモデルの長さ以上なら渡さない（CLI の既定のままで足りる）', contextLimitWindow(1_000_000, 1_000_000, {}) === null && contextLimitWindow(900_000, 200_000, {}) === null);
  t.ok('選んでいなければ渡さない', contextLimitWindow(null, 1_000_000, {}) === null);
  t.ok('利用者が環境変数に同名を置いていれば渡さない', contextLimitWindow(200_000, 1_000_000, { [AUTO_COMPACT_WINDOW_ENV]: '150000' }) === null);
  t.ok('下限の線でも CLI の窓の下限（10 万）に収まる', contextLimitWindow(CONTEXT_LIMIT_MIN, 1_000_000, {}) >= 100_000, String(contextLimitWindow(CONTEXT_LIMIT_MIN, 1_000_000, {})));

  // ---- bot ----
  t.ok('bot の既定の線は 50 万（組み立て直し 45 万 + 安全網 5 万）', BOT_CONTEXT_LIMIT_DEFAULT === 500_000 && botContextLimit(undefined, 1_000_000) === 500_000 && botContextLimit(300_000) === 300_000 && botContextLimit(1, 1_000_000) === 500_000);
  t.ok('bot の組み立て直しの線 = 選んだ線 − 5 万（既定の 50 万なら 45 万で同じ）', botRebuildTokens(500_000, 1_000_000) === 450_000 && botRebuildTokens(400_000) === 350_000);
  t.ok('選んでいなければ 45 万（普通の会話の minTokens は読まない）。下限は 7 万', botRebuildTokens(null, 1_000_000) === 450_000 && botRebuildTokens(70_000) === 70_000 && botRebuildTokens(100_000) === 70_000);
  // 組み立て直し・CLI の窓は、選んだ線も既定の線も同じ式（モデルの長さで丸めた線 − 5 万 / turnCompactLimit）で決まる
  {
    const claude = { id: 'claude', capabilities: { autoCompactWindow: true } };
    // server.mjs の delegatedCompaction と同じ: 選んでいなければ既定の線を、選んだ線と同じ経路に渡す
    const windowOf = (line, modelTokens) => turnCompactLimit(claude, validContextLimit(line) ? line : BOT_CONTEXT_LIMIT_DEFAULT,
      { meta: {}, readListed: async () => modelTokens }, {});
    t.ok('窓 1M: 選んでいない bot は組み立て直し 45 万・CLI の窓 533,000', botRebuildTokens(null, 1_000_000) === 450_000 && await windowOf(null, 1_000_000) === 533_000);
    t.ok('窓 270k: 選んでいない bot の組み立て直しはモデルの長さ − 5 万', botRebuildTokens(null, 270_000) === 220_000 && botContextLimit(null, 270_000) === 270_000);
    t.ok('窓 200k: 選んでいない bot は組み立て直し 15 万・CLI の窓は付けない（200k を選んだときと同じ）',
      botRebuildTokens(null, 200_000) === 150_000 && await windowOf(null, 200_000) === null && await windowOf(200_000, 200_000) === null && botContextLimit(null, 200_000) === 200_000);
    t.ok('窓 200k: 40 万を選んだ bot も組み立て直し 15 万・CLI の窓は付けない', botRebuildTokens(400_000, 200_000) === 150_000 && await windowOf(400_000, 200_000) === null);
    t.ok('窓 200k でも、窓より短い線（15 万）を選んだ bot は選んだとおり（組み立て直し 10 万・窓 183,000）', botRebuildTokens(150_000, 200_000) === 100_000 && await windowOf(150_000, 200_000) === 183_000);
    t.ok('窓が分からない: 丸めは 40 万まで（既定の線 50 万も 40 万になる）',
      botRebuildTokens(null, null) === 350_000 && await windowOf(null, undefined) === 433_000 && botRebuildTokens(900_000, null) === 350_000 && botContextLimit(900_000) === CONTEXT_LIMIT_UNKNOWN_CAP);
    t.ok('利用者が環境変数を置いていれば、選んでいない bot にも窓を付けない',
      await turnCompactLimit(claude, BOT_CONTEXT_LIMIT_DEFAULT, { meta: {}, readListed: async () => 1_000_000 }, { [AUTO_COMPACT_WINDOW_ENV]: '400000' }) === null);
  }
  // 安全網（組み立て直し + 5 万 = 50 万）は、モデルの長さで丸められる（選んだ線・既定の線とも、実行値と窓は同じ関数を通る）
  t.ok('bot の既定の線 50 万は、窓の短いモデルではモデルの長さに丸める（200k のモデルなら 20 万・長さ不明は 40 万まで）',
    effectiveContextLimit(BOT_CONTEXT_LIMIT_DEFAULT, 200_000) === 200_000 && effectiveContextLimit(BOT_CONTEXT_LIMIT_DEFAULT, 1_000_000) === 500_000
    && effectiveContextLimit(BOT_CONTEXT_LIMIT_DEFAULT, null) === CONTEXT_LIMIT_UNKNOWN_CAP && effectiveContextLimit(900_000, null) === CONTEXT_LIMIT_UNKNOWN_CAP
    && contextLimitWindow(BOT_CONTEXT_LIMIT_DEFAULT, 200_000, {}) === null && contextLimitWindow(BOT_CONTEXT_LIMIT_DEFAULT, 1_000_000, {}) === 533_000);
  t.ok('選んだ線が付いた bot の会話は、今までどおり動く（組み立て直し = 線 − 5 万・窓 = 線 + 3.3 万）',
    botRebuildTokens(150_000) === 100_000 && contextLimitWindow(150_000, 1_000_000, {}) === 183_000 && botContextLimit(150_000) === 150_000);

  // ---- モデルの一覧の長さ ----
  t.ok('"1M" / "200k" をトークン数にする', tokensFromSize('1M') === 1_000_000 && tokensFromSize('200k') === 200_000 && tokensFromSize('1.5m') === 1_500_000 && tokensFromSize('x') === null);
  t.ok('説明の "with 1M context" から長さを読む', contextTokensOf({ value: 'opus[1m]', description: 'Opus 5.5 with 1M context · test' }) === 1_000_000);
  t.ok('説明に無ければ値の末尾の [1m] から読む', contextTokensOf({ value: 'claude-fable-5-1[1m]', description: 'Fable 5.1 · test' }) === 1_000_000);
  t.ok('どちらも無ければ null', contextTokensOf({ value: 'sonnet', description: 'Sonnet 5.5 · test' }) === null);

  // ---- bot の候補ごとの線 ----
  const base = { levels: [{ id: 'level_1', name: 'a' }, { id: 'level_2', name: 'b' }], tiers: { level_1: ['claude:opus', 'codex:'], level_2: ['claude:sonnet'] }, efforts: {} };
  const ok = validateBotRouting({ ...base, contexts: { level_1: { 'claude:opus': 300_000, 'gone:x': 100_000 }, level_2: {} } });
  t.ok('候補の線は、その候補があるものだけ残す（空のレベルは持たない）', JSON.stringify(ok?.contexts) === JSON.stringify({ level_1: { 'claude:opus': 300_000 } }), JSON.stringify(ok?.contexts));
  t.ok('壊れた線（70,000 未満・整数でない）が 1 つでもあれば拒む', validateBotRouting({ ...base, contexts: { level_1: { 'claude:opus': 5 } } }) === null
    && validateBotRouting({ ...base, contexts: { level_1: { 'claude:opus': 200_000.5 } } }) === null);
  t.ok('選んでいなければ contexts を持たない', validateBotRouting(base) && !('contexts' in validateBotRouting(base)));
  t.ok('候補の線を引く（level の順で最初の 1 つ・無ければ null）', botCandidateContext(ok, 'claude:opus') === 300_000 && botCandidateContext(ok, 'codex:') === null && botCandidateContext(null, 'x') === null);

  // ---- 委譲の候補ごとの線 ----
  const settings = { levels: [{ id: 'fast' }, { id: 'deep' }], tiers: { fast: ['claude:haiku'], deep: ['claude:opus'] } };
  const pruned = pruneContexts({ fast: { 'claude:haiku': 100_000, 'claude:opus': 100_000 }, gone: { x: 100_000 }, deep: {} }, settings);
  t.ok('段に無い候補・レベルと空の行を落とす', JSON.stringify(pruned) === JSON.stringify({ fast: { 'claude:haiku': 100_000 } }), JSON.stringify(pruned));
  t.ok('何も残らなければ undefined', pruneContexts({ gone: { x: 100_000 } }, settings) === undefined && pruneContexts(null, settings) === undefined);
  t.ok('子へ渡す線は、選んだものだけ（選んでいなければ null = 自動）', contextLimitFor({ settings: { contexts: pruned }, tier: 'fast', candidate: 'claude:haiku' }) === 100_000
    && contextLimitFor({ settings: { contexts: pruned }, tier: 'fast', candidate: 'claude:opus' }) === null
    && contextLimitFor({ settings: {}, tier: 'fast', candidate: 'claude:haiku' }) === null);

  // ---- 行に渡す形（web） ----
  const models = { '': { resolvesTo: 'opus' }, opus: { contextTokens: 1_000_000 }, sonnet: {} };
  t.ok('モデルの長さは一覧から。既定の行は解決先の値', modelContextTokens(models, 'opus') === 1_000_000 && modelContextTokens(models, '') === 1_000_000 && modelContextTokens(models, 'sonnet') === null);
  const conv = contextTarget({ models, model: 'opus', agent: { id: 'claude', capabilities: { autoCompactWindow: true } } });
  t.ok('会話の既定の線はモデルの長さ', conv.defaultValue === 1_000_000 && conv.managed === null && conv.modelTokens === 1_000_000, JSON.stringify(conv));
  t.ok('bot の既定は 50 万、委譲は「自動」（既定の点なし）', contextTarget({ kind: 'bot', models, model: 'opus' }).defaultValue === BOT_CONTEXT_DEFAULT
    && contextTarget({ kind: 'delegation', models, model: 'opus' }).defaultValue === null);
  t.ok('線を受け取れないエージェントは「○○ が自動で管理」の選べない行', contextTarget({ models, model: '', agent: { id: 'antigravity', label: 'Antigravity', capabilities: { autoCompactWindow: false } } }).managed === 'Antigravity'
    && contextTarget({ models, model: '', agent: { id: 'x', capabilities: { autoCompactWindow: true } } }).managed === null
    && contextTarget({ models, model: '', agent: { id: 'x' } }).managed === null);
  const unknown = contextTarget({ models, model: 'sonnet' });
  t.ok('モデルの長さが分からなければ 40 万までの行にし、測った値があればそれを使う', contextRange(unknown).max === 400_000 && unknown.modelTokens === null
    && contextTarget({ models, model: 'sonnet', measured: 272_000 }).modelTokens === 272_000 && contextRange(contextTarget({ models, model: 'sonnet', measured: 272_000 })).max === 272_000);
  t.ok('行の範囲は 70k から。目盛りは 100k・200k・400k', contextRange(conv).min === 70_000 && contextRange(conv).ticks.join() === '100000,200000,400000');
  t.ok('壊れた選びは「選んでいない」として扱う', contextTarget({ models, model: 'opus', value: -5 }).value === null && contextTarget({ models, model: 'opus', value: 300_000 }).value === 300_000);

  // ---- 候補ごとの線の更新（web） ----
  const w1 = withContext({}, 'fast', 'claude:haiku', 100_000);
  t.ok('候補に値を入れる', JSON.stringify(w1) === JSON.stringify({ fast: { 'claude:haiku': 100_000 } }));
  t.ok('入れ直しても元は変えない', Object.keys(w1.fast).length === 1 && JSON.stringify(withContext(w1, 'fast', 'codex', 150_000).fast) === JSON.stringify({ 'claude:haiku': 100_000, codex: 150_000 }) && Object.keys(w1.fast).length === 1);
  t.ok('null で外し、空の行は残さない', JSON.stringify(withContext(w1, 'fast', 'claude:haiku', null)) === '{}');

  // ---- メーターの分母 ----
  t.ok('選んだ線があればそれ。モデルの長さを超えなければ', meterLine({ limit: 150_000, windowTokens: 1_000_000 }) === 150_000);
  t.ok('選んでいなければ、会話はモデルの長さ・bot は 50 万', meterLine({ windowTokens: 1_000_000 }) === 1_000_000 && meterLine({ windowTokens: 1_000_000, bot: true }) === 500_000);
  t.ok('選んだ線がモデルの長さより長ければ、モデルの長さ（実際に動く長さ）', meterLine({ limit: 900_000, windowTokens: 200_000 }) === 200_000 && meterLine({ windowTokens: 100_000, bot: true }) === 100_000);
  t.ok('モデルの長さが分からなければ線をそのまま。どちらも無ければ null', meterLine({ limit: 300_000 }) === 300_000 && meterLine({ bot: true }) === 500_000 && meterLine({}) === null);
  // モデルを変えて、保存してある線が新しいモデルの長さを超えたとき: 走らせる値もメーターも、新しいモデルの長さに揃う
  {
    const saved = 900_000, shorter = 200_000;
    t.ok('保存した線が新しいモデルの長さを超えたら、実行値もメーターもモデルの長さ（CLI の既定のままで足りるので窓は渡さない）',
      effectiveContextLimit(saved, shorter) === shorter && contextLimitWindow(saved, shorter, {}) === null && meterLine({ limit: saved, windowTokens: shorter }) === shorter
      && contextTarget({ models: { m: { contextTokens: shorter } }, model: 'm', value: saved }).modelTokens === shorter);
    t.ok('長さの分かるモデルへ戻れば、保存した線は（長さに収まる分は）そのまま効く', effectiveContextLimit(150_000, shorter) === 150_000 && contextLimitWindow(150_000, shorter, {}) === 183_000);
  }

  // ---- モデルの長さの読み取り（Grok・互換の接続先） ----
  const grokModels = { '': { resolvesTo: 'grok-x', contextWindowTokens: 256_000 }, 'grok-x': { contextWindowTokens: 256_000 }, 'grok-y': { contextWindowTokens: null } };
  t.ok('Grok の一覧の contextWindowTokens も読む（contextTokens が無いとき）。既定の行もそのまま・解決先からも読める',
    modelContextTokens(grokModels, 'grok-x') === 256_000 && modelContextTokens(grokModels, '') === 256_000 && modelContextTokens(grokModels, 'grok-y') === null
    && modelContextTokens({ '': { resolvesTo: 'grok-x' }, 'grok-x': { contextWindowTokens: 131_072 } }, '') === 131_072);
  t.ok('両方あれば contextTokens が先', modelContextTokens({ a: { contextTokens: 1_000_000, contextWindowTokens: 200_000 } }, 'a') === 1_000_000);
  const declared = contextTarget({ models, model: 'opus', known: 64_000 });
  t.ok('互換の接続先に書いてある長さ（known）は、一覧・測った窓より先に使う', declared.modelTokens === 64_000 && declared.defaultValue === 64_000
    &&contextTarget({ models, model: 'sonnet', measured: 272_000, known: 128_000 }).modelTokens === 128_000
    && contextTarget({ models, model: 'opus', known: 0 }).modelTokens === 1_000_000 && contextTarget({ models, model: 'sonnet', known: null }).modelTokens === null,
    JSON.stringify(declared));
  t.ok('壊れた線は無視する', meterLine({ limit: 0, windowTokens: 200_000 }) === 200_000 && meterLine({ limit: 1.5, windowTokens: 200_000 }) === 200_000);
}
