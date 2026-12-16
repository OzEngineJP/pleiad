import { collect, measure, readLimits, toolBytes, TOOL_SERVERS, SNAPSHOT_AGENTS, SNAPSHOT_LOCALES } from '../lib/instruction-snapshot.mjs';

export const name = 'builtin-tool-limits';
export const title = '組み込みの道具の大きさ: 道具 1 つの定義・サーバーごとの数・全部の合計の上限';

const WRITE_LIMITS = 'node tests/instruction-snapshot.mjs --write-limits';

// 外部 MCP の直の宣言の上限（core/context-mcp-tools.mjs）と同じ数え方（説明 + 入力の定義のバイト）で、組み込みの道具にも上限を置く。
// 上限は tests/instruction-limits.json。上げるときは同じ PR でその表を直す（差分に出る）。
export default async function (t) {
  const data = await collect();
  const limits = await readLimits();
  const now = measure(data);

  for (const locale of SNAPSHOT_LOCALES) {
    t.ok(`道具の定義の合計の上限（${locale}）が tests/instruction-limits.json にある`, Number.isFinite(limits.tools?.[locale]));
    t.ok(`道具の定義の合計が上限以内（${locale}: ${now.tools[locale]} / ${limits.tools?.[locale]} トークン。上げるなら表を同じ PR で直す。今に合わせるなら ${WRITE_LIMITS}）`, now.tools[locale] <= limits.tools[locale]);
    t.ok(`道具 1 つの定義の上限（${locale}）が表にある`, Number.isFinite(limits.toolBytes?.[locale]));
    for (const agent of SNAPSHOT_AGENTS) {
      for (const tool of data[locale].agents[agent].tools) {
        const bytes = toolBytes(tool);
        t.ok(`${tool.server} / ${tool.name} の定義が上限以内（${locale}・${agent}: ${bytes} / ${limits.toolBytes?.[locale]} バイト。短くするか、表を同じ PR で直す）`, bytes <= limits.toolBytes[locale]);
      }
    }
  }
  for (const server of TOOL_SERVERS) {
    t.ok(`${server} の道具の数の上限が表にある`, Number.isFinite(limits.toolCount?.[server]));
    t.ok(`${server} の道具の数が上限以内（${now.toolCount[server]} / ${limits.toolCount?.[server]}。増やすなら表を同じ PR で直す）`, now.toolCount[server] <= limits.toolCount[server]);
  }
}
