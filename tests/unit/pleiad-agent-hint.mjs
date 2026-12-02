// 担当の一覧の Pleiad Agent の出し方（web/pleiad-agent-hint.mjs・web/composer-controls.mjs）。
// PC のホストは Pleiad Agent を既定で載せない（AGENT_HOST_BACKENDS に書いたときだけ）。
//   - デスクトップで試験提供がオフ: 一覧に Pleiad Agent を出さない（クラウドのホストは 設定 › リモート から開く）
//   - デスクトップで試験提供がオン: 通常の使えるエージェントとして Pleiad のロゴ付きで出す（◇ にしない）
//   - Plus のブラウザーの PC の窓（クラウドを使えるアカウント）: 「クラウドで開く」の案内行を Pleiad のロゴ付きで出す
import { N } from '../lib/dom-stub.mjs';
import { setAgentBrands } from '../../web/agent-brands.mjs';
import { renderModel } from '../../web/composer-controls.mjs';
import { createCloudLink, pleiadAgentHint } from '../../web/pleiad-agent-hint.mjs';

export const name = 'pleiad-agent-hint';
export const title = '担当の一覧の Pleiad Agent（デスクトップの試験提供オフ非表示・オンはロゴ付き・PC の窓の「クラウドで開く」）';

const t = key => key;
const backends = [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }];

/** 窓の中の画面（子）と窓を開いたページ（親）を、postMessage の最小の写しでつなぐ */
function pair() {
  const sent = [];
  const listeners = [];
  const parent = { postMessage: (data, origin) => sent.push({ data, origin }) };
  const win = { parent, addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } };
  const deliver = (data, source = parent) => listeners.forEach(fn => fn({ data, source }));
  return { win, sent, deliver };
}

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
  test.ok('一覧に Pleiad Agent があれば案内しない',
    pleiadAgentHint({ backends: [...backends, { id: 'pleiad-agent' }], t }) === null);
  test.ok('担当がまだ届いていなければ案内しない', pleiadAgentHint({ backends: [], t }) === null);

  test.ok('デスクトップ（試験提供オフ）: 案内行を出さない',
    pleiadAgentHint({ backends, t }) === null);

  test.ok('Plus の土台（クラウド）: 案内しない（Pleiad Agent は必ずある。無いのは版の食い違い）',
    pleiadAgentHint({ backends, plusHost: { status: {} }, t }) === null);

  const { win, sent, deliver } = pair();
  const link = createCloudLink({ win });
  test.ok('窓の中の画面は、作ったときに親へ「クラウドを使えるか」を聞く（秘密は載せない）',
    sent.length === 1 && sent[0].data.type === 'pleiad:cloud-ask' && Object.keys(sent[0].data).join() === 'type');

  test.ok('返事が来る前: 案内しない（使えるか分からない）', pleiadAgentHint({ backends, cloudLink: link, t }) === null);
  test.ok('返事が来るまでは、見るたびに聞き直す', sent.length >= 2);

  deliver({ type: 'pleiad:cloud', available: true }, { postMessage() {} });
  test.ok('親以外からの返事は受けない', pleiadAgentHint({ backends, cloudLink: link, t }) === null);

  deliver({ type: 'pleiad:cloud', available: true });
  const toCloud = pleiadAgentHint({ backends, cloudLink: link, t });
  test.ok('クラウドを使える（PC の窓の中）: 「クラウドで開く」のボタンを出す',
    toCloud?.status === 'composer.pleiadAgent.useCloud' && toCloud.action?.label === 'composer.pleiadAgent.toCloud');
  const before = sent.length;
  toCloud.action.run();
  test.ok('ボタン: 親に「土台を前に出して」と送る（読み込み直さない）',
    sent.length === before + 1 && sent.at(-1).data.type === 'pleiad:open-cloud');
  link.available();
  test.ok('返事を受けたあとは聞き直さない', sent.length === before + 1);

  // ---- エージェントの一覧の描画: 試験提供オフなら出ない、オンならロゴ付きで出る、◇ にならない
  const orig = { fetch: globalThis.fetch, body: globalThis.document.body };
  globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => '' });
  document.body = new N('body');
  try {
    const baseBrands = [
      { id: 'claude', label: 'Claude Code', brand: { logo: 'claude.svg', mark: false } },
      { id: 'codex', label: 'Codex', brand: { logo: 'openai.svg', mark: true } },
    ];
    setAgentBrands(baseBrands);

    const offPop = openAgentList({ backends, agentHint: pleiadAgentHint({ backends, t }) });
    const offRow = find(offPop, (n) => n.attrs['data-key'] === 'backend:pleiad-agent')[0] ?? null;
    test.ok('デスクトップ（試験提供オフ）: エージェントの一覧に Pleiad Agent の行が出ない',
      offRow === null && find(offPop, (n) => n._classes().includes('agent-off')).length === 0);

    const hintPop = openAgentList({ backends: [backends[0]], backendSwitchable: false, agentHint: toCloud });
    const hintRow = find(hintPop, (n) => n.attrs['data-key'] === 'backend:pleiad-agent')[0] ?? null;
    const hintLogo = hintRow ? find(hintRow, (n) => n._classes().includes('row-be'))[0] : null;
    test.ok('PC の窓の案内行（一覧に未登録のホスト）でも、アイコンは Pleiad のロゴで ◇ にならない',
      Boolean(hintLogo?.classList.contains('row-be-pleiad-agent'))
      && hintLogo?.querySelector('use')?.getAttribute('href') === '#brand-mark-pleiad-icon'
      && !hintLogo?.textContent.includes('◇'), hintLogo?.outerHTML);

    const optedBackends = [...backends, { id: 'pleiad-agent', label: 'Pleiad Agent' }];
    setAgentBrands([...baseBrands, { id: 'pleiad-agent', label: 'Pleiad Agent', brand: { logo: 'pleiad-icon.svg', mark: true } }]);
    const onPop = openAgentList({ backends: optedBackends, agentHint: pleiadAgentHint({ backends: optedBackends, t }) });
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

  deliver({ type: 'pleiad:cloud', available: false });
  test.ok('クラウドを使えない（許可の外・使い切り）: 何も出さない', pleiadAgentHint({ backends, cloudLink: link, t }) === null);
}
