// 毎晩の整理の状態の決まり（web/memory-model.mjs。DOM に触れない）:
// 実効の入切・確定の未ログインと、払い先の都合で整理を飛ばしている印。
import { learnEnabledOf, authOutOf, billingSkippedView } from '../../web/memory-model.mjs';

export const name = 'memory-model';
export const title = '記憶の自動整理: 実効の入切・認証の確かさ・払い先の都合で飛ばしている印';

export default async function (t) {
  // ---- 実効の入切（learnEnabledOf）
  t.ok('status.enabled があればそれが実効値', learnEnabledOf({ enabled: true }, {}) === true && learnEnabledOf({ enabled: false }, { memoryAutoLearn: true }) === false);
  t.ok('status.enabled が無くて memoryAutoLearn も無いなら OFF（paused の逆にはしない）', learnEnabledOf({}, {}) === false && learnEnabledOf({}, { memoryLearnPaused: false }) === false);
  t.ok('memoryAutoLearn が true でも paused が残っていれば OFF', learnEnabledOf({}, { memoryAutoLearn: true, memoryLearnPaused: true }) === false);
  t.ok('memoryAutoLearn が true で止めていなければ ON', learnEnabledOf({}, { memoryAutoLearn: true }) === true && learnEnabledOf({}, { memoryAutoLearn: true, memoryLearnPaused: false }) === true);
  t.ok('様子も設定も無ければ OFF', learnEnabledOf(null, null) === false && learnEnabledOf(undefined, undefined) === false);

  // ---- 認証の確かさ
  const out = { supported: true, installed: true, loggedIn: false };
  const unconf = { supported: true, installed: true, loggedIn: false, unconfirmed: true };
  const pend = { supported: true, installed: true, loggedIn: false, pending: true };
  const inside = { supported: true, installed: true, loggedIn: true };
  t.ok('確定の未ログインだけ authOut', authOutOf(out) === true);
  t.ok('受動の未確認は未ログインにしない', authOutOf(unconf) === false);
  t.ok('確認中（pending）は未ログインにしない', authOutOf(pend) === false);
  t.ok('ログイン済み・非対応・未インストールは未ログインにしない',
    authOutOf(inside) === false && authOutOf({ supported: false }) === false && authOutOf({ supported: true, installed: false, loggedIn: false }) === false);

  // ---- 払い先の都合で整理を飛ばしている印（memory.learnStatus の billingSkipped。数と種別・符号だけで、ワークスペースの ID も発言も持たない）
  const skip = (over = {}) => ({ count: 2, personal: 1, org: 1, codes: ['pc_not_in_workspace'], since: 1, nearLookback: false, ...over });
  t.ok('飛ばしていなければ出さない（印が無い・null・数が 0・壊れた形）',
    billingSkippedView({ enabled: true }, { enabled: true }) === null && billingSkippedView({ billingSkipped: null }, { enabled: true }) === null
    && billingSkippedView({ billingSkipped: skip({ count: 0 }) }, { enabled: true }) === null && billingSkippedView({ billingSkipped: 'x' }, { enabled: true }) === null
    && billingSkippedView(null, { enabled: true }) === null && billingSkippedView(undefined) === null);
  t.ok('飛ばしていれば 1 文だけ出す（まだ期間には遠い: near は false）', (() => {
    const v = billingSkippedView({ billingSkipped: skip() }, { enabled: true });
    return v && v.near === false;
  })());
  t.ok('読み返す期間（14 日）に近いか超えたら、古い発言の一文も足す（near）', billingSkippedView({ billingSkipped: skip({ nearLookback: true }) }, { enabled: true })?.near === true);
  t.ok('毎晩の整理が止まっているときは出さない（飛ばしているのではなく動いていない）', billingSkippedView({ billingSkipped: skip() }, { enabled: false }) === null);
  t.ok('見せるのは near だけ（符号・ID・数は画面に渡さない）', (() => {
    const v = billingSkippedView({ billingSkipped: skip({ tenantId: 'org-secret', text: '秘密の本文' }) }, { enabled: true });
    return Object.keys(v).join() === 'near' && !JSON.stringify(v).includes('secret') && !JSON.stringify(v).includes('秘密');
  })());
}
