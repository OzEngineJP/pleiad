// 下書きの持ち主（web/channels/ch-drafts.mjs）: チャンネルの削除通知は、通知を出したホストの下書きだけを消す。
// 手元とクラウドに同じ ID のチャンネルがあるとき、クラウドの削除で手元の書きかけを消さない。
import { feedDraftKey, threadDraftKey } from '../../web/channels/ch-attach-model.mjs';
import { draftStore, removeChannelDrafts } from '../../web/channels/ch-drafts.mjs';

export const name = 'channel-drafts-host';
export const title = '下書きの持ち主: 削除通知は通知元のホストの分だけ消す';

const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbbbb';

export default async function (t) {
  draftStore().clear();
  const put = (channelId, hostId, text, at) => {
    draftStore().set(feedDraftKey(channelId, hostId), { text: `${text} feed`, attached: [], at });
    draftStore().set(threadDraftKey(channelId, 'p_1', hostId), { text: `${text} thread`, attached: [], at: at + 1 });
  };

  t.ok('同じチャンネル・スレッドでもホストごとに別の key', feedDraftKey('c_1') !== feedDraftKey('c_1', OTHER)
    && threadDraftKey('c_1', 'p_1') !== threadDraftKey('c_1', 'p_1', OTHER));

  // 別ホスト（クラウド）のチャンネルが消えた通知: そのホストの下書きだけを消す
  put('c_1', null, 'own', 1);
  put('c_1', OTHER, 'remote', 3);
  removeChannelDrafts('c_1', OTHER);
  t.ok('別ホストの削除通知で手元の下書きは消えない', draftStore().get(feedDraftKey('c_1'))?.text === 'own feed'
    && draftStore().get(threadDraftKey('c_1', 'p_1'))?.text === 'own thread');
  t.ok('通知元のホストの下書きは消える', !draftStore().has(feedDraftKey('c_1', OTHER))
    && !draftStore().has(threadDraftKey('c_1', 'p_1', OTHER)));

  // 手元のチャンネルが消えた通知: 手元の分だけを消し、別ホストの同じ ID の下書きは残す
  put('c_1', null, 'own2', 5);
  put('c_1', OTHER, 'remote2', 7);
  removeChannelDrafts('c_1');
  t.ok('手元の削除通知で別ホストの下書きは消えない', !draftStore().has(feedDraftKey('c_1'))
    && draftStore().get(feedDraftKey('c_1', OTHER))?.text === 'remote2 feed');
  t.ok('手元の削除通知で手元の下書きは消える', !draftStore().has(threadDraftKey('c_1', 'p_1'))
    && draftStore().get(threadDraftKey('c_1', 'p_1', OTHER))?.text === 'remote2 thread');
  draftStore().clear();
}
