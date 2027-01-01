// 互換の接続先の長いモデル用の、1 行だけのモデル一覧（Codex の model_catalog_json）。
// Codex は一覧に無いモデルの長さを CODEX_FALLBACK_CONTEXT_TOKENS で切り、model_context_window では広げられない
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Codex が一覧に無いモデルに付ける長さの上限（codex-rs/models-manager の model_info_from_slug。rust-v0.177.3） */
export const CODEX_FALLBACK_CONTEXT_TOKENS = 272_000; // wait: Codex 側の固定の上限。これを超える長さのときだけモデル一覧で渡す

let instructions;
/** update_plan の道具の使い方の節（見出しから次の見出しの前まで） */
const PLAN_SECTIONS = /^## (?:Planning|`update_plan`)\n[\s\S]*?(?=^##? |(?![\s\S]))/gm;
/**
 * 一覧に無いモデルの基本の指示の文（core/codex-model/。出どころは同じ所の LICENSE-codex.txt）。送る中身が一覧なしのときと同じになるように、
 * - update_plan の道具が無効（Codex の既定）なら、その節を外す。Codex は独自の一覧があると外さない
 *   （codex-rs/prompts の without_update_plan_instructions を呼ぶ条件が config.model_catalog の無いこと）
 * - Codex の Windows 版の配布物は CRLF で取り込んでいるので、改行を合わせる
 */
function baseInstructions(updatePlan) {
  instructions ??= fs.readFileSync(new URL('./codex-model/prompt.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const text = updatePlan ? instructions : instructions.replace(PLAN_SECTIONS, '');
  return process.platform === 'win32' ? text.replace(/\n/g, '\r\n') : text;
}

/**
 * 推論の強さは全部並べる。空のままだと、一覧に載ったモデルは役割に強さを書いた spawn_agent を断る（一覧に無いモデルは確かめない）。
 * 並べると ultra の送る値が max に変わるので、multi_agent_reasoning_effort で一覧なしと同じ medium にする
 */
const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];

/** 一覧の行。長さと推論の強さのほかは model_info_from_slug の既定と同じにして、接続先へ送る要求を一覧なしのときと変えない */
export function codexModelCatalogEntry(model, tokens, { updatePlan = false } = {}) {
  return {
    slug: model,
    display_name: model,
    description: null,
    supported_reasoning_levels: REASONING_EFFORTS.map(effort => ({ effort, description: '' })),
    multi_agent_reasoning_effort: 'medium',
    shell_type: 'unified_exec',
    visibility: 'none',
    supported_in_api: true,
    priority: 99,
    additional_speed_tiers: [],
    service_tiers: [],
    availability_nux: null,
    upgrade: null,
    base_instructions: baseInstructions(updatePlan),
    include_skills_usage_instructions: false,
    include_plugin_usage_instructions: false,
    include_apps_usage_instructions: false,
    supports_reasoning_summary_parameter: true,
    default_reasoning_summary: 'auto',
    support_verbosity: false,
    default_verbosity: null,
    apply_patch_tool_type: null,
    web_search_tool_type: 'text',
    truncation_policy: { mode: 'bytes', limit: 10_000 },
    supports_image_detail_original: false,
    context_window: tokens,
    max_context_window: tokens,
    effective_context_window_percent: 95,
    experimental_supported_tools: [],
    input_modalities: ['text', 'image'],
    supports_search_tool: false,
    use_responses_lite: false,
  };
}

const contentOf = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

/**
 * 一覧のファイルを中身のハッシュの名前で置き、絶対パスを返す。同じ中身があれば書き直さない。
 * 書きかけを読ませないように、別の名前に書いてから置き換える。鍵・URL・接続先の名前は入れない
 */
export function writeCodexModelCatalog(dataDir, model, tokens, options) {
  const text = JSON.stringify({ models: [codexModelCatalogEntry(model, tokens, options)] });
  const dir = path.resolve(dataDir, 'run');
  const file = path.join(dir, `codex-models-${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}.json`);
  if (contentOf(file) === text) return file;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' });
    // 別の書き手が同じ中身を先に置いて読まれていると、Windows の rename は落ちる
    try { fs.renameSync(tmp, file); } catch (err) { if (contentOf(file) !== text) throw err; }
  } finally { fs.rmSync(tmp, { force: true }); }
  return file;
}
