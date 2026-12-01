// 担当の一覧に Pleiad Agent が無いときの案内（web/pleiad-agent-hint.mjs）。
// PC のホストは Pleiad Agent を既定で載せない（AGENT_HOST_BACKENDS に書いたときだけ）。ブラウザーの人には直せないので、
// 使える場所（クラウドのホスト）と、そこへ移るボタンを出す
import { pleiadAgentHint } from '../../web/pleiad-agent-hint.mjs';

export const name = 'pleiad-agent-hint';
export const title = '担当の一覧に Pleiad Agent が無いときの案内（デスクトップ・Plus の PC・クラウドへ移るボタン）';

const t = key => key;
const backends = [{ id: 'claude', label: 'Claude Code' }];
const pc = { id: 'pc-host', kind: 'pc', status: 'ready' };
const cloud = { id: 'cloud:new', kind: 'cloud', status: 'offline' };
const plusHost = (status, chosen = []) => ({ status, choose: id => { chosen.push(id); return true; } });

export default async function (test) {
  test.ok('一覧に Pleiad Agent があれば案内しない',
    pleiadAgentHint({ backends: [...backends, { id: 'pleiad-agent' }], t }) === null);
  test.ok('担当がまだ届いていなければ案内しない', pleiadAgentHint({ backends: [], t }) === null);

  const desktop = pleiadAgentHint({ backends, t });
  test.ok('デスクトップ: 使えない行として、試験中であることと PC で試す方法を出す（ボタンは無い）',
    desktop?.id === 'pleiad-agent' && desktop.status === 'composer.pleiadAgent.desktop' && !desktop.action);

  test.ok('Plus でクラウドのホストにつないでいる: 案内しない（クラウドには入っている）',
    pleiadAgentHint({ backends, plusHost: plusHost({ host: { ...cloud, id: 'cloud-host' }, hosts: [pc, cloud] }), t }) === null);

  const noCloud = pleiadAgentHint({ backends, plusHost: plusHost({ host: pc, hosts: [pc] }), t });
  test.ok('Plus でクラウドを使えない: クラウドのホストで使えることだけ出す（ボタンは無い）',
    noCloud?.status === 'composer.pleiadAgent.plusOnly' && !noCloud.action);

  const chosen = [];
  let reloaded = 0;
  const toCloud = pleiadAgentHint({ backends, plusHost: plusHost({ host: pc, hosts: [pc, cloud] }, chosen),
    reload: () => { reloaded++; }, t });
  test.ok('Plus の PC でクラウドを使える: 「クラウドで使う」のボタンを出す',
    toCloud?.status === 'composer.pleiadAgent.useCloud' && toCloud.action?.label === 'composer.pleiadAgent.toCloud');
  toCloud.action.run();
  test.ok('ボタン: クラウドのホストを選び直して読み込み直す', chosen.join() === cloud.id && reloaded === 1);

  let refused = 0;
  pleiadAgentHint({ backends, plusHost: { status: { host: pc, hosts: [pc, cloud] }, choose: () => false },
    reload: () => { refused++; }, t }).action.run();
  test.ok('選び直せなかった（アカウントが決まっていない）ときは読み込み直さない', refused === 0);
}
