// 担当の一覧に Pleiad Agent が無いときの案内（web/pleiad-agent-hint.mjs）。
// PC のホストは Pleiad Agent を既定で載せない（AGENT_HOST_BACKENDS に書いたときだけ）。ブラウザーの人には直せないので、
// Plus のブラウザーの PC の窓の中では、土台のクラウドを前に出すボタン（読み込み直さない）を出す
import { createCloudLink, pleiadAgentHint } from '../../web/pleiad-agent-hint.mjs';

export const name = 'pleiad-agent-hint';
export const title = '担当の一覧に Pleiad Agent が無いときの案内（デスクトップ・Plus の土台・PC の窓の「クラウドで開く」）';

const t = key => key;
const backends = [{ id: 'claude', label: 'Claude Code' }];

/** 窓の中の画面（子）と窓を開いたページ（親）を、postMessage の最小の写しでつなぐ */
function pair() {
  const sent = [];
  const listeners = [];
  const parent = { postMessage: (data, origin) => sent.push({ data, origin }) };
  const win = { parent, addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } };
  const deliver = (data, source = parent) => listeners.forEach(fn => fn({ data, source }));
  return { win, sent, deliver };
}

export default async function (test) {
  test.ok('一覧に Pleiad Agent があれば案内しない',
    pleiadAgentHint({ backends: [...backends, { id: 'pleiad-agent' }], t }) === null);
  test.ok('担当がまだ届いていなければ案内しない', pleiadAgentHint({ backends: [], t }) === null);

  const desktop = pleiadAgentHint({ backends, t });
  test.ok('デスクトップ: 使えない行として、試験中であることと PC で試す方法を出す（ボタンは無い）',
    desktop?.id === 'pleiad-agent' && desktop.status === 'composer.pleiadAgent.desktop' && !desktop.action);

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
  test.ok('クラウドを使える: 「クラウドで開く」のボタンを出す',
    toCloud?.status === 'composer.pleiadAgent.useCloud' && toCloud.action?.label === 'composer.pleiadAgent.toCloud');
  const before = sent.length;
  toCloud.action.run();
  test.ok('ボタン: 親に「土台を前に出して」と送る（読み込み直さない）',
    sent.length === before + 1 && sent.at(-1).data.type === 'pleiad:open-cloud');
  link.available();
  test.ok('返事を受けたあとは聞き直さない', sent.length === before + 1);

  deliver({ type: 'pleiad:cloud', available: false });
  test.ok('クラウドを使えない（許可の外・使い切り）: 何も出さない', pleiadAgentHint({ backends, cloudLink: link, t }) === null);
}
