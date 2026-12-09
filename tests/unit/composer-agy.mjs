// 入力欄の設定: Antigravity と互換の接続先のチップ（docs/design-system.md「入力欄の設定」）。
//
//   - `agy models`（id<TAB>表示名）の読み取り、段違いの系統へのまとめ、既定のモデル（ログの label）
//   - 段 → agy に渡す引数（--model と --effort を同時に渡さない）
//   - エフォートの段（既定が分からないときに「既定」の段を作らない）と、段の候補（effortOptions）
//   - 互換の接続先を選んでいるときのモデルのチップの字
// プロセスも LLM も呼ばない（`agy models` の行は agy 1.2.8 の実際の出力を写してある）。
import { parseAgyModels, defaultLabelFromLog, buildAgyModels, agyTarget } from "../../core/backends/antigravity-models.mjs";
import { effortOptions } from "../../core/effort.mjs";
import { resolvedModel, effortStops, modelChipLabel, modelRowIds, holdsDefault, endpointChipLabel, middleEllipsis } from "../../web/composer-labels.mjs";

export const name = "composer-agy";
export const title = "入力欄の設定: Antigravity の段違いと既定・接続先のチップ";

const TAB = String.fromCharCode(9), NL = String.fromCharCode(10), CR = String.fromCharCode(13);
// `agy models` の実際の出力（agy 1.2.8、2026-09-23）
const OUTPUT = [
  "Fetching available models...",
  ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"],
  ["gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)"],
  ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)"],
  ["gemini-3.1-pro-high", "Gemini 3.1 Pro (High)"],
  ["gemini-3.1-pro-low", "Gemini 3.1 Pro (Low)"],
  ["gemini-4-hydrogen-xhigh", "Gemini 4 Hydrogen (XHigh)"],
  ["gemini-4-hydrogen-high", "Gemini 4 Hydrogen (High)"],
  ["gemini-4-hydrogen-medium", "Gemini 4 Hydrogen (Medium)"],
  ["gemini-4-hydrogen-low", "Gemini 4 Hydrogen (Low)"],
  ["claude-sonnet-4-6", "Claude Sonnet 4.6 (Thinking)"],
  ["claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)"],
  ["gpt-oss-120b-medium", "GPT-OSS 120B (Medium)"],
].map((l) => (Array.isArray(l) ? l.join(TAB) : l)).join(CR + NL) + CR + NL;
const LOG = 'I0923 03:02:52.462073       1 model_config_manager.go:327] Propagating selected model override to backend: label="Gemini 3.8 Flash (High)"';

export default async function (t) {
  // ---- agy models の読み取り
  const rows = parseAgyModels(OUTPUT);
  t.ok("見出しを捨て、id と表示名を読む（CRLF でも）",
    rows.length === 12 && rows[0].id === "gemini-3.8-flash-high" && rows[0].label === "Gemini 3.8 Flash (High)" && rows[11].label === "GPT-OSS 120B (Medium)",
    JSON.stringify(rows.slice(0, 2)));
  t.ok("表示名の無い行（古い形）は id を名前にする",
    JSON.stringify(parseAgyModels("Fetching available models..." + NL + "fake-1" + NL + "fake-2  説明" + NL)) === JSON.stringify([{ id: "fake-1", label: "fake-1" }, { id: "fake-2", label: "説明" }]));
  t.ok("ログから既定のモデルの表示名を読む（無ければ null）", defaultLabelFromLog("x" + NL + LOG + NL) === "Gemini 3.8 Flash (High)" && defaultLabelFromLog("nothing") === null);

  // ---- 系統にまとめる
  const m = buildAgyModels(rows, defaultLabelFromLog(LOG));
  t.ok("段違いはすべて id のまま残し、系統の名前（段の印を除いた表示名）を付ける",
    ["gemini-3.8-flash-high", "gemini-3.8-flash-medium", "gemini-3.8-flash-low"].every((id) => m[id]?.label === "Gemini 3.8 Flash" && m[id].family === "gemini-3.8-flash"),
    JSON.stringify(m["gemini-3.8-flash-low"]));
  t.ok("系統の段は弱い順・その id の段が defaultEffort",
    JSON.stringify(m["gemini-3.8-flash-low"].efforts) === '["low","medium","high"]' && m["gemini-3.8-flash-low"].defaultEffort === "low"
      && JSON.stringify(m["gemini-3.1-pro-high"].efforts) === '["low","high"]',
    JSON.stringify(m["gemini-3.1-pro-high"]));
  t.ok("表に出すのは系統ごとに 1 つ（既定を含む系統は既定、無ければ medium、無ければ先頭）",
    !m["gemini-3.8-flash-high"].hidden && m["gemini-3.8-flash-medium"].hidden && m["gemini-3.8-flash-low"].hidden
      && !m["gemini-3.1-pro-high"].hidden && m["gemini-3.1-pro-low"].hidden);
  t.ok("段違いの無いモデルは表示名のまま・段なし（(Thinking) や 1 つだけの (Medium) はまとめない）",
    m["claude-sonnet-4-6"].label === "Claude Sonnet 4.6 (Thinking)" && m["claude-sonnet-4-6"].efforts.length === 0 && !m["claude-sonnet-4-6"].family
      && m["gpt-oss-120b-medium"].label === "GPT-OSS 120B (Medium)" && m["gpt-oss-120b-medium"].efforts.length === 0,
    JSON.stringify(m["gpt-oss-120b-medium"]));
  t.ok("既定はログの表示名で引いた id", m[""].resolvesTo === "gemini-3.8-flash-high" && m[""].defaultEffort === "high", JSON.stringify(m[""]));
  // xhigh は Gemini 4 Hydrogen の 4 つ目の段（独立した行にしない）。xhigh の無い系統は 3 段のまま
  t.ok("xhigh は系統の 4 つ目の段（弱い順）。xhigh の無い系統は 3 段のまま",
    JSON.stringify(m["gemini-4-hydrogen-xhigh"].efforts) === '["low","medium","high","xhigh"]' && m["gemini-4-hydrogen-xhigh"].family === "gemini-4-hydrogen"
      && m["gemini-4-hydrogen-xhigh"].defaultEffort === "xhigh" && m["gemini-4-hydrogen-xhigh"].label === "Gemini 4 Hydrogen"
      && m["gemini-4-hydrogen-medium"].efforts.length === 4 && !m["gemini-4-hydrogen-medium"].hidden
      && m["gemini-4-hydrogen-xhigh"].hidden && m["gemini-4-hydrogen-high"].hidden && m["gemini-4-hydrogen-low"].hidden
      && JSON.stringify(m["gemini-3.8-flash-low"].efforts) === '["low","medium","high"]',
    JSON.stringify(m["gemini-4-hydrogen-xhigh"]));
  t.ok("xhigh は段の id に解決して --model だけ渡す（--effort は渡さない）",
    JSON.stringify(agyTarget("gemini-4-hydrogen-high", "xhigh", m)) === '{"model":"gemini-4-hydrogen-xhigh"}'
      && JSON.stringify(agyTarget("gemini-4-hydrogen-xhigh", "low", m)) === '{"model":"gemini-4-hydrogen-low"}'
      && JSON.stringify(agyTarget("gemini-3.8-flash-high", "xhigh", m)) === '{"model":"gemini-3.8-flash-high"}');
  const unknown = buildAgyModels(rows, null);
  t.ok("既定が分からなければ「既定（agy の設定）」で段は選べない（理由を添える）",
    unknown[""].label === "既定（agy の設定）" && !unknown[""].resolvesTo && unknown[""].efforts.length === 0 && Boolean(unknown[""].effortReason)
      && !unknown["gemini-3.8-flash-medium"].hidden,
    JSON.stringify(unknown[""]));
  t.ok("一覧が引けていないときも同じ", buildAgyModels([], null)[""].label === "既定（agy の設定）");

  // ---- agy に渡す引数
  t.ok("段が無ければ model だけ（'' なら既定のモデルを明示する。既定が分からなければ何も渡さない）",
    JSON.stringify(agyTarget("", "", m)) === '{"model":"gemini-3.8-flash-high"}' && agyTarget("gemini-3.1-pro-low", "", m).model === "gemini-3.1-pro-low"
      && JSON.stringify(agyTarget("", "", unknown)) === "{}" && JSON.stringify(agyTarget("", "", {})) === "{}");
  t.ok("段があれば同じ系統の段違いの id に解決し、--effort は渡さない",
    JSON.stringify(agyTarget("gemini-3.8-flash-low", "high", m)) === '{"model":"gemini-3.8-flash-high"}'
      && JSON.stringify(agyTarget("", "low", m)) === '{"model":"gemini-3.8-flash-low"}');
  t.ok("系統に無い段・段の無いモデルでは段を捨てる",
    JSON.stringify(agyTarget("gemini-3.1-pro-high", "medium", m)) === '{"model":"gemini-3.1-pro-high"}'
      && JSON.stringify(agyTarget("claude-sonnet-4-6", "high", m)) === '{"model":"claude-sonnet-4-6"}');
  t.ok("一覧も既定も分からないときは素の --effort だけ（agy が選ばれているモデルに当てる）",
    JSON.stringify(agyTarget("", "low", unknown)) === '{"effort":"low"}' && JSON.stringify(agyTarget("x-1", "low", {})) === '{"model":"x-1"}');
  t.ok("一覧を引けないとき、xhigh は --effort として渡さない（model があればそれだけ、無ければ何も渡さない）",
    JSON.stringify(agyTarget("", "xhigh", unknown)) === "{}" && JSON.stringify(agyTarget("", "xhigh", {})) === "{}"
      && JSON.stringify(agyTarget("gemini-4-hydrogen-high", "xhigh", {})) === '{"model":"gemini-4-hydrogen-high"}');

  // ---- エフォートの候補（core/effort.mjs）
  const agy = { id: "antigravity", models: async () => m };
  const def = await effortOptions(agy, "");
  t.ok("antigravity の段は既定のモデルの系統から出し、既定の段に印",
    JSON.stringify(Object.keys(def)) === '["","low","medium","high"]' && def[""].resolvesTo === "high" && def.high.isDefault && def.low.note === "gemini-3.8-flash-low",
    JSON.stringify(def));
  const legacy = await effortOptions(agy, "gemini-3.8-flash-low");
  t.ok("以前の会話が持つ段違いの id でも段が出る（今の段は low）", legacy[""].resolvesTo === "low" && legacy.low.isDefault, JSON.stringify(legacy[""]));
  const none = await effortOptions({ id: "antigravity", models: async () => unknown }, "");
  t.ok("既定が分からないときは段なしで理由を返す", JSON.stringify(Object.keys(none)) === '[""]' && Boolean(none[""].reason), JSON.stringify(none));

  // ---- 画面の字（web/composer-labels.mjs）
  const efforts = { "": { resolvesTo: "high" }, low: {}, medium: {}, high: {} };
  t.ok("チップ: 段違いの id を選んでいても系統の名前 · 段",
    modelChipLabel(m, "gemini-3.8-flash-low", { "": { resolvesTo: "low" }, low: {}, medium: {}, high: {} }, "") === "Gemini 3.8 Flash · low"
      && modelChipLabel(m, "", efforts, "") === "Gemini 3.8 Flash · high"
      && modelChipLabel(m, "gemini-3.8-flash-low", { "": { resolvesTo: "low" }, low: {}, medium: {}, high: {} }, "high") === "Gemini 3.8 Flash · high");
  t.ok("チップ: 既定が分からなければ「既定（agy の設定）」だけ", modelChipLabel(unknown, "", { "": {} }, "") === "既定（agy の設定）" && resolvedModel(unknown, "").label === "既定（agy の設定）");
  const stopsUnknown = effortStops({ "": {}, minimal: {}, low: {}, medium: {}, high: {} }, "");
  t.ok("既定の段が分からないときは「既定」の段を作らず、つまみを出さない（unset）",
    JSON.stringify(stopsUnknown.stops) === '["minimal","low","medium","high"]' && stopsUnknown.def === null && stopsUnknown.current === "" && stopsUnknown.unset === true,
    JSON.stringify(stopsUnknown));
  const stopsKnown = effortStops(efforts, "");
  t.ok("既定の段が分かれば、それが今の段", stopsKnown.current === "high" && stopsKnown.def === "high" && !stopsKnown.unset, JSON.stringify(stopsKnown));
  // 棒は右へ高くなる。Grok の CLI は強い順（xhigh → low）で返すので、弱い順に並べ直す（既定・今の段は名前で引く）
  const grokOrder = effortStops({ "": { resolvesTo: "high" }, xhigh: {}, high: {}, medium: {}, low: {} }, "low");
  t.ok("強い順で来た段は弱い順に並べる（右へ行くほど強い）。既定・今の段は名前のまま",
    JSON.stringify(grokOrder.stops) === '["low","medium","high","xhigh"]' && grokOrder.def === "high" && grokOrder.current === "low",
    JSON.stringify(grokOrder));
  const grokMinimal = effortStops({ "": {}, max: {}, xhigh: {}, high: {}, medium: {}, low: {}, minimal: {}, none: {} }, "");
  t.ok("none・minimal も語彙に入る", JSON.stringify(grokMinimal.stops) === '["none","minimal","low","medium","high","xhigh","max"]', JSON.stringify(grokMinimal));
  const odd = effortStops({ "": {}, turbo: {}, high: {}, low: {} }, "");
  t.ok("語彙の外の段を含むときは元の順のまま", JSON.stringify(odd.stops) === '["turbo","high","low"]', JSON.stringify(odd));
  t.ok("既定の段が分からず既定に従うときは、チップに段を書かない", modelChipLabel({ "": { label: "既定に従う" } }, "", { "": {}, low: {} }, "") === "既定に従う");
  const ids = modelRowIds(m, "gemini-3.8-flash-low");
  t.ok("一覧は系統ごとに 1 行で、選んでいる段違いの id がその系統を代表する",
    JSON.stringify(ids) === JSON.stringify(["gemini-3.8-flash-low", "gemini-3.1-pro-high", "gemini-4-hydrogen-medium", "claude-sonnet-4-6", "claude-opus-4-6-thinking", "gpt-oss-120b-medium"]),
    JSON.stringify(ids));
  t.ok("選んでいなければ既定の id が代表し、系統の行に既定の札",
    modelRowIds(m, "")[0] === "gemini-3.8-flash-high" && holdsDefault(m, "gemini-3.8-flash-low") && !holdsDefault(m, "gemini-3.1-pro-high"));

  // ---- 互換の接続先のチップ
  t.ok("接続先: 接続先 · モデル（段が決まっていれば · 段）",
    endpointChipLabel({ connection: "local", model: "lfm2.5-2.6b" }).text === "local · lfm2.5-2.6b"
      && endpointChipLabel({ connection: "仕事用", model: "gpt-5.6", effort: "high" }).text === "仕事用 · gpt-5.6 · high");
  const long = endpointChipLabel({ connection: "とても長い接続先の名前をつけた場合の例", model: "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct", effort: "medium" });
  t.ok("接続先: 長い名前とモデル ID は真ん中を詰め、段は削らない。全体は full に",
    long.text.endsWith(" · medium") && long.text.length < 60 && long.text.includes("…")
      && long.full === "とても長い接続先の名前をつけた場合の例 · accounts/fireworks/models/qwen3-coder-480b-a35b-instruct · medium",
    long.text);
  t.ok("接続先: 接続先が無ければ選ぶよう促す", endpointChipLabel({}).text === "接続先を選ぶ");
  t.ok("真ん中を詰める", middleEllipsis("abcdefghij", 5) === "ab…ij" && middleEllipsis("abc", 5) === "abc");
}
