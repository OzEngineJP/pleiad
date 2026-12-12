// エージェントのロゴの表（web/agent-brands.mjs）を、client.mjs と React の束（web/generated/）が同じ 1 つの実体で引く。
//   - 設定の委譲の「レベルごとの候補」のチップ（web/ui/channels/RoutingLevels.tsx → paintWhoChip）は、エージェントの種類ごとのロゴを出す。
//     ◇ になるのは、ロゴの無いエージェント・知らないエージェント・互換の接続先のときだけ
//   - agent-brands.mjs・brand-marks.mjs は vite が束ねない（core/published-web.mjs の SHARED_BROWSER_MODULES）。
//     束ねると束の中に空の表の写しができ、React の画面のロゴが全部 ◇ になる（12-01 に設定の委譲のページが React に移って起きた）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { N } from '../lib/dom-stub.mjs';
import { AGENTS } from '../../core/backends/agents.mjs';
import { SHARED_BROWSER_MODULES } from '../../core/published-web.mjs';
import { PLEIAD_AGENT, agentBrand, setAgentBrands } from '../../web/agent-brands.mjs';
import { paintWhoChip } from '../../web/composer-controls.mjs';
import { brandMark } from '../../web/context-tabs.mjs';
import { agentLogo, backendLogo } from '../../web/side.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const name = 'agent-logo-shared';
export const title = 'エージェントのロゴ: 委譲の候補のチップは種類ごとのロゴ（知らない・ロゴ無し・互換の接続先だけ ◇）、ロゴの表は束ねず 1 つの実体';

export default async function (t) {
  const orig = { fetch: globalThis.fetch, parser: globalThis.DOMParser, body: globalThis.document.body };
  // mark 型のロゴは文書内シンボルを読みに行く（web/brand-marks.mjs）。ここでは取得の中身は見ないので、空振りで返す
  globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => '' });
  document.body = new N('body');
  try {
    setAgentBrands([
      { id: 'claude', label: 'Claude Code', brand: { logo: 'claude.svg', mark: false } },
      { id: 'codex', label: 'Codex', brand: { logo: 'openai.svg', mark: true } },
      { id: 'antigravity', label: 'Antigravity', brand: { logo: 'gemini.svg', mark: true } },
      { id: 'grok', label: 'Grok Build', brand: { logo: 'grok.svg', mark: true } },
      { id: 'fake', label: 'Fake', brand: null },
    ]);
    const chipOf = (opts) => { const chip = new N('button'); paintWhoChip(chip, { model: 'm', effort: 'medium', ...opts }); return chip; };
    const iconOf = (chip) => chip.children[0];

    const img = iconOf(chipOf({ backend: 'claude' }));
    const claudeUrl = new URL('../../web/brand/claude.svg', import.meta.url).href;
    t.ok('画像のロゴ（Claude）: <img> で、.row-be-claude', img.classList.contains('row-be-claude') && img.querySelector('img')?.src === claudeUrl && !img.textContent.includes('◇'), img.outerHTML);
    for (const [backend, logo] of [['codex', 'openai'], ['antigravity', 'gemini'], ['grok', 'grok']]) {
      const icon = iconOf(chipOf({ backend }));
      t.ok(`mark 型のロゴ（${backend}）: 文書内シンボル #brand-mark-${logo} を指す`, icon.classList.contains(`row-be-${backend}`)
        && icon.querySelector('use')?.getAttribute('href') === `#brand-mark-${logo}` && !icon.textContent.includes('◇'), icon.outerHTML);
    }
    const none = iconOf(chipOf({ backend: 'fake' }));
    t.ok('ロゴの無いエージェントは ◇', none.textContent === '◇' && !none.querySelector('img') && !none.querySelector('use'), none.outerHTML);
    const unknown = iconOf(chipOf({ backend: 'not-listed' }));
    t.ok('一覧に無いエージェントは ◇', unknown.textContent === '◇', unknown.outerHTML);
    const compat = iconOf(chipOf({ backend: 'claude', endpoint: true }));
    t.ok('互換の接続先の候補は、エージェントにロゴがあっても ◇', compat.classList.contains('compat-mark') && compat.textContent === '◇', compat.outerHTML);

    // Pleiad Agent: 一覧に未登録のホスト（試験提供オフの PC）でも Pleiad のロゴになり ◇ にならない
    const specBrand = AGENTS[PLEIAD_AGENT].brand;
    const resolvedBrand = agentBrand(PLEIAD_AGENT);
    t.ok('Pleiad Agent の既定ロゴは core/backends/agents.mjs の定義と一致する',
      resolvedBrand?.logo === specBrand.logo && resolvedBrand?.mark === specBrand.mark, JSON.stringify(resolvedBrand));
    const paChip = iconOf(chipOf({ backend: PLEIAD_AGENT }));
    const paSide = backendLogo(PLEIAD_AGENT, 'Pleiad Agent');
    const paAgent = agentLogo(PLEIAD_AGENT);
    const paTab = brandMark(PLEIAD_AGENT);
    t.ok('Pleiad Agent（一覧に未登録でも）: チップ・会話の一覧・エージェントロゴ・文脈の表のすべてで Pleiad のロゴ（◇ にならない）',
      [paChip, paSide, paAgent].every(el => el.classList.contains('row-be-pleiad-agent')
        && el.querySelector('use')?.getAttribute('href') === '#brand-mark-pleiad-icon'
        && !el.textContent.includes('◇'))
      && paTab.tagName === 'SVG' && paTab.outerHTML.includes('#brand-mark-pleiad-icon') && !paTab.textContent.includes('◇'),
      [paChip.outerHTML, paSide.outerHTML, paTab.outerHTML].join(' / '));

    setAgentBrands([{ id: PLEIAD_AGENT, label: 'Pleiad Agent', brand: specBrand }]);
    const paListed = iconOf(chipOf({ backend: PLEIAD_AGENT }));
    t.ok('Pleiad Agent（一覧に登録あり・試験提供オン/クラウド）: Pleiad のロゴ（◇ にならない）',
      paListed.classList.contains('row-be-pleiad-agent')
      && paListed.querySelector('use')?.getAttribute('href') === '#brand-mark-pleiad-icon'
      && !paListed.textContent.includes('◇'), paListed.outerHTML);
  } finally {
    globalThis.fetch = orig.fetch;
    globalThis.DOMParser = orig.parser;
    if (orig.body === undefined) delete document.body; else document.body = orig.body;
    setAgentBrands([]);
  }

  // ---- 束（vite）: ロゴの表とシンボルは束ねず、client.mjs が読むものと同じ web/ のファイルを読む
  t.ok('agent-brands.mjs・brand-marks.mjs は束ねないモジュール', ['agent-brands.mjs', 'brand-marks.mjs'].every(f => SHARED_BROWSER_MODULES.includes(f)), SHARED_BROWSER_MODULES.join(','));
  const { default: configure } = await import('../../vite.config.mjs');
  const config = configure({ mode: 'production', command: 'build' });
  const importer = path.join(ROOT, 'web', 'ui', 'entry.tsx');
  for (const file of ['agent-brands.mjs', 'brand-marks.mjs']) {
    const resolved = config.plugins.find(plugin => plugin.name === 'pleiad-shared-browser-modules')
      .resolveId('../' + file, importer);
    t.ok(file + ' は画面と同じ外部モジュールを参照する', resolved?.external && resolved.id === '/' + file);
  }
  let built = null;
  try { built = JSON.parse(fs.readFileSync(path.join(ROOT, 'web', 'generated', 'bundled-sources.json'), 'utf8')); } catch { /* 下の判定で落とす */ }
  t.ok('web/generated/bundled-sources.json がある（無ければ npm run build:web が先）', Array.isArray(built) && built.length > 0);
  const copied = (built ?? []).filter(rel => SHARED_BROWSER_MODULES.includes(rel));
  t.ok('束の中に束ねないモジュールの写しが無い（あれば client.mjs が入れた状態が React の画面から見えない）', copied.length === 0, copied.join(','));
}
