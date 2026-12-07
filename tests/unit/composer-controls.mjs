// 担当の一覧の Pleiad Agent の行の描画（web/composer-controls.mjs の agent の面）。
// PC のホストは Pleiad Agent を既定で載せない（PLEIAD_BACKENDS に書いたときだけ）。
//   - デスクトップで試験提供がオフ: 一覧に Pleiad Agent を出さない
//   - デスクトップで試験提供がオン: 通常の使えるエージェントとして Pleiad のロゴ付きで出す（◇ にしない）
//   - PC の窓の案内行（選べない行）: アイコンは Pleiad のロゴで ◇ にしない
import { N } from '../lib/dom-stub.mjs';
import { setAgentBrands } from '../../web/agent-brands.mjs';
import { renderModel } from '../../web/composer-controls.mjs';

export const name = 'composer-controls';
export const title = '担当の一覧の Pleiad Agent（試験提供オフ非表示・オンはロゴ付き・PC の窓の案内行）';

const t = key => key;
const backends = [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }];

function find(node, pred, out = []) {
  for (const c of node.children ?? []) { if (c instanceof N && pred(c)) out.push(c); find(c, pred, out); }
  return out;
}

function openAgentList(target) {
  const pop = new N('div');
  const noop = () => {};
  renderModel({
    pop,
    target: {
      backend: 'claude', backendSwitchable: target.backends.length > 1,
      models: {}, model: '', efforts: {}, effort: '', effortDisabled: true, modes: {}, mode: '',
      ...target,
    },
    on: { backend: noop, model: noop, effort: noop, endpoint: noop, account: noop },
    hide: noop,
  });
  find(pop, (n) => n.attrs['data-key'] === 'nav:agent')[0].click();
  return pop;
}

export default async function (test) {
  const orig = { fetch: globalThis.fetch, body: globalThis.document.body };
  globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => '' });
  document.body = new N('body');
  try {
    const baseBrands = [
      { id: 'claude', label: 'Claude Code', brand: { logo: 'claude.svg', mark: false } },
      { id: 'codex', label: 'Codex', brand: { logo: 'openai.svg', mark: true } },
    ];
    setAgentBrands(baseBrands);

    const offPop = openAgentList({ backends });
    const offRow = find(offPop, (n) => n.attrs['data-key'] === 'backend:pleiad-agent')[0] ?? null;
    test.ok('デスクトップ（試験提供オフ）: エージェントの一覧に Pleiad Agent の行が出ない',
      offRow === null && find(offPop, (n) => n._classes().includes('agent-off')).length === 0);

    const hint = { id: 'pleiad-agent', label: 'Pleiad Agent', status: 'composer.pleiadAgent.useCloud',
      action: { label: 'composer.pleiadAgent.toCloud', run() {} } };
    const hintPop = openAgentList({ backends: [backends[0]], agentHint: hint });
    const hintRow = find(hintPop, (n) => n.attrs['data-key'] === 'backend:pleiad-agent')[0] ?? null;
    const hintLogo = hintRow ? find(hintRow, (n) => n._classes().includes('row-be'))[0] : null;
    test.ok('PC の窓の案内行でも、アイコンは Pleiad のロゴで ◇ にならない',
      Boolean(hintLogo?.classList.contains('row-be-pleiad-agent'))
      && hintLogo?.querySelector('use')?.getAttribute('href') === '#brand-mark-pleiad-icon'
      && !hintLogo?.textContent.includes('◇'), hintLogo?.outerHTML);

    const optedBackends = [...backends, { id: 'pleiad-agent', label: 'Pleiad Agent' }];
    setAgentBrands([...baseBrands, { id: 'pleiad-agent', label: 'Pleiad Agent', brand: { logo: 'pleiad-icon.svg', mark: true } }]);
    const onPop = openAgentList({ backends: optedBackends });
    const onRow = find(onPop, (n) => n.attrs['data-key'] === 'backend:pleiad-agent')[0] ?? null;
    const onLogo = onRow ? find(onRow, (n) => n._classes().includes('row-be'))[0] : null;
    test.ok('デスクトップ（試験提供オン）: 選べるエージェントとしてロゴ付きで出て、◇ にならない',
      onRow?.tagName === 'BUTTON' && onRow.attrs['aria-disabled'] !== 'true'
      && Boolean(onLogo?.classList.contains('row-be-pleiad-agent'))
      && onLogo?.querySelector('use')?.getAttribute('href') === '#brand-mark-pleiad-icon'
      && !onLogo?.textContent.includes('◇')
      && find(onRow, (n) => n._classes().includes('tag')).length === 0, onRow?.outerHTML);
  } finally {
    globalThis.fetch = orig.fetch;
    if (orig.body === undefined) delete document.body; else document.body = orig.body;
    setAgentBrands([]);
  }
}