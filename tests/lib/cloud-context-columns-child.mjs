// PLEIAD_KIND=cloud の子プロセスで読む。host-policy は読み込み時に環境を見るため、親とは別プロセスにする。
import { DOC_AGENT_IDS, isEntryNativeTo } from '../../core/backends/context-capabilities.mjs';
import { evaluateDocCells, toggleDocAgentRule } from '../../core/context-agents.mjs';
import { buildDocMatrix } from '../../core/context-doc-matrix.mjs';
import { buildMcpMatrix, planMcpRowPress } from '../../core/context-mcp-matrix.mjs';
import { toggleMcpAgent } from '../../core/context-settings.mjs';
import { agentMcpRules } from '../../core/context-runtime.mjs';
import { AGENTS, changeHostInstructions, changePleiadInstructions, layerInstructions, screenState, turnInstructions } from '../../core/pleiad-instructions.mjs';

const out = [];
const check = (name, ok, detail = null) => out.push({ name, ok: Boolean(ok), detail });

const claudeFile = {
  kind: 'instruction', name: 'CLAUDE.md', path: '/work/CLAUDE.md', realPath: '/work/CLAUDE.md', source: 'claude', scope: 'directory',
  origins: [{ source: 'claude', scope: 'directory', path: '/work/CLAUDE.md', realPath: '/work/CLAUDE.md' }],
};
check('クラウドの指示・Skills の表は Pleiad Agent 1 列', DOC_AGENT_IDS.join() === 'pleiad-agent', DOC_AGENT_IDS);
check('host から渡すクラウドの Pleiad Agent は CLAUDE.md を自分では読まない', !isEntryNativeTo('pleiad-agent', 'instruction', claudeFile));
const docRule = toggleDocAgentRule('instruction', claudeFile, { off: [], spread: [] }, 'pleiad-agent', true);
const docCell = evaluateDocCells('instruction', claudeFile, docRule)['pleiad-agent'];
check('指示ファイルを Pleiad Agent で入れると spread のオンになる', docRule.spread?.join() === 'pleiad-agent' && docCell?.on === true && docCell.mode === 'spread', { docRule, docCell });
const docs = buildDocMatrix({ kind: 'instruction', legacyConfig: {}, docAgentsConfig: null });
check('指示・Skills の表は、列に無い読み込み元のエージェントの名前も渡す', docs.agents.join() === 'pleiad-agent'
  && docs.labels['pleiad-agent'] === 'Pleiad Agent' && Boolean(docs.labels.claude) && Boolean(docs.labels.codex), docs.labels);

const matrix = buildMcpMatrix({
  kind: { owner: 'native' },
  native: { claude: [{ name: 'shared', transport: 'stdio' }], codex: [], 'pleiad-agent': [] },
  columns: ['pleiad-agent'],
});
const row = matrix.rows.find(r => r.key === 'shared');
check('クラウドの外部 MCP の表は Pleiad Agent 1 列で、ほかのエージェントの定義は出どころに残る',
  matrix.agents.join() === 'pleiad-agent' && row?.origins?.join() === 'claude' && row.cells['pleiad-agent']?.mode === 'toggle',
  { agents: matrix.agents, row });
check('他のエージェントの定義だけある MCP は、行のスイッチでも Pleiad Agent に戻せる',
  row?.rowRestore === 'default' && row.restoreAgents?.join() === 'pleiad-agent' && !row.rowLocked,
  { restore: row?.rowRestore, agents: row?.restoreAgents, locked: row?.rowLocked });
const press = planMcpRowPress(row, matrix.agents, null, true);
check('行のスイッチの計画は Pleiad Agent をオンにする', press.changes?.length === 1 && press.changes[0].agent === 'pleiad-agent' && press.changes[0].on === true, press);
const nextAgents = toggleMcpAgent({ off: {}, spread: {} }, { name: 'shared', agent: 'pleiad-agent', on: true }, { registered: [], native: { claude: ['shared'], 'pleiad-agent': [] } });
const relay = agentMcpRules({ mcp: { agents: nextAgents } }, 'pleiad-agent')?.relay({ name: 'shared', status: 'candidate', origins: [{ source: 'claude' }] });
check('保存した spread は実行時の中継に効く', nextAgents.spread?.shared?.join() === 'pleiad-agent' && relay === null, { nextAgents, relay });
check('クラウドでは Claude のコネクターの行を足さない', matrix.connectors === 'none' && !matrix.rows.some(r => r.kind === 'connector'), matrix.connectors);
check('列の表示名は内部の id ではなく製品名', matrix.labels?.['pleiad-agent'] === 'Pleiad Agent', matrix.labels);

const full = [{ id: 'u-full01', on: true, name: 'full', body: 'body', target: 'all', agents: [...AGENTS] }];
const narrow = [{ id: 'u-narrow1', on: true, name: 'narrow', body: 'body', target: 'all', agents: ['claude'] }];
const screen = screenState(full, 'ja');
check('Pleiad の指示の画面は Pleiad Agent 1 列で、従来の「全部」は入っている', screen.agents.length === 1 && screen.agents[0].id === 'pleiad-agent'
  && screen.agents[0].label === 'Pleiad Agent' && screen.items[0].agents.join() === 'pleiad-agent', screen);
const saved = changePleiadInstructions([], { action: 'save', name: 'new', body: 'body', target: 'all', agents: ['pleiad-agent'] }, 'ja');
check('Pleiad Agent だけを選んだ指示を保存できる', saved.length === 1 && saved[0].pleiadAgent === true && saved[0].agents.join() === AGENTS.join(), saved);
const off = changePleiadInstructions(full, { action: 'toggleAgent', id: 'u-full01', agent: 'pleiad-agent', on: false }, 'ja');
const offTurn = agent => turnInstructions({ list: off, locale: 'ja', child: false, routing: true, supported: true, canDelegate: true, bridge: true, agent })[0];
check('従来の「全部」をクラウドで切っても PC の組と項目の入り切りは変わらず、Pleiad Agent には入らない',
  off[0].on === true && off[0].pleiadAgent === false && off[0].agents.length === AGENTS.length
  && offTurn('pleiad-agent')?.reason === 'agent' && offTurn('claude')?.inserted === true,
  { off, cloud: offTurn('pleiad-agent'), pc: offTurn('claude') });
const on = changePleiadInstructions(narrow, { action: 'toggleAgent', id: 'u-narrow1', agent: 'pleiad-agent', on: true }, 'ja');
const onTurn = turnInstructions({ list: on, locale: 'ja', child: false, routing: true, supported: true, canDelegate: true, bridge: true, agent: 'pleiad-agent' })[0];
check('絞った項目は Pleiad Agent を入れると会話に届く', on[0].pleiadAgent === true && onTurn?.inserted === true, { on, onTurn });

const account = [{ id: 'u-shared1', on: true, name: 'shared', body: 'body', target: 'all', agents: [...AGENTS], pleiadAgent: true }];
const hostOff = changeHostInstructions([], account, { action: 'toggleAgent', id: 'u-shared1', agent: 'pleiad-agent', on: false }, 'ja');
const layeredOff = layerInstructions(hostOff, account)[0];
const hostOn = changeHostInstructions(hostOff, account, { action: 'toggleAgent', id: 'u-shared1', agent: 'pleiad-agent', on: true }, 'ja');
check('アカウントの項目に、この PC だけの Pleiad Agent の入り切りを重ねられる（戻すと上書きを外す）',
  hostOff.length === 1 && hostOff[0].pleiadAgent === false && layeredOff.pleiadAgent === false
  && hostOn.length === 1 && hostOn[0].pleiadAgent === undefined,
  { hostOff, layeredOff, hostOn });

console.log(JSON.stringify(out));
