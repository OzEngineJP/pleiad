// 毎ターン最初に読み込まれる指示のうち、Pleiad が足した文の量（「① 量を見せる」）。
// 会話の右パネルの「指示の量」の面が、自分で書いた指示（記録の行の tokens）と並べて出す。
// 数えるのは、このターンで実際にエージェントへ渡した文だけ。数え方は画面と同じ estimateTokens（実際のトークナイザーではない）
import { estimateTokens } from '../web/token-estimate.mjs';

/** 内訳の並び（画面の並び）。Visualize の説明・Skills の一覧・委譲ツールの説明・Pleiad の指示・コンテキストの案内・ブラウザーの説明・コンピューターの操作の説明・Pleiad の操作（pleiad_control）の説明・秘密情報と変数の一覧・シェルのツール（pleiad_shell）の説明 */
export const PLEIAD_INSTRUCTION_PARTS = ['visualize', 'skills', 'agents', 'added', 'guide', 'browser', 'computer', 'control', 'secrets', 'shell'];

/**
 * 渡し方はバックエンドで違う（core/backends/*.mjs の runTurn）:
 *   - pleiad_agents を受け取るもの（capabilities.plyAgents。Claude・Codex）: 指示欄に pleiad_context の prompt・Visualize の説明・ブラウザーの説明・
 *     pleiad_agents の instructions（その後ろに Pleiad の指示）
 *     Antigravity も plyAgents。Visualize の説明は起動時のシステムプロンプト（制限した会話は agent.md）、pleiad_agents の説明と Pleiad の指示は
 *     発言の前に足す。発言の前の分は毎ターンではなく、内容が変わったとき・agy を起こし直したとき・一定のターンごとに送り、
 *     それ以外のターンは会話の記録に残った前の分を読む（core/backends/antigravity-context.mjs の instructionsDue）。量は渡しているものとして数える
 *   - 受け取らないもの（plyAgents でないもの）: pleiad_context の prompt・ブラウザーの説明・Pleiad の指示だけ。Visualize と pleiad_agents は渡さない
 * context は pleiad_context の内訳（contextTools の sections。pleiad_context を開かないターンは null）、agents は Pleiad の指示を足す前の
 * pleiad_agents の instructions、added は Pleiad の指示の記録（入れた項目だけ text がある）。computer は pleiad_computer の指示文
 * （3 つのバックエンドとも渡す。エージェントごとの呼び方を足したもの。core/backends/computer-delivery.mjs の computerPrompt）。
 * control は pleiad_control（操作の一覧）の指示文。全会話・3 つのバックエンドに渡す。
 * secrets は秘密情報と変数の一覧の文（名前だけ。core/secrets-prompt.mjs）。一覧が空の会話には渡さない。
 * shell は pleiad_shell の使い方の文。エージェントのシェルのツールを切った会話にだけ渡す。
 * 戻り: [{ id, tokens }]。渡さなかった（0 の）ものは載せない
 */
export function pleiadInstructionParts({ plyAgents = false, context = null, visualize = null, browser = null, agents = null, added = null, computer = null, control = null, secrets = null, shell = null } = {}) {
  const text = {
    visualize: plyAgents ? visualize : null,
    skills: context?.skills,
    agents: plyAgents ? agents : null,
    added: (added ?? []).map(a => a?.text).filter(Boolean).join('\n\n'),
    guide: context?.guide,
    browser,
    computer,
    control,
    secrets,
    shell,
  };
  return PLEIAD_INSTRUCTION_PARTS.map(id => ({ id, tokens: estimateTokens(text[id]) })).filter(p => p.tokens > 0);
}
