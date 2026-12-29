// 画面の部品の単体試験で、会話の行の取り口（web/conversation-rows.mjs）を作る。state は手元の一覧と開いている会話を持つ物
// （呼ぶたびに読むので、後から入れ替わってもよい）。hostId を渡すと、開いている会話はそのホストの会話で、行は held から引く。
import { createConversationRows } from '../../web/conversation-rows.mjs';
import { isOwnHost } from '../../web/host-ref.mjs';

export const testRows = (state, { hostId = '', held } = {}) => createConversationRows({
  list: () => state.sessions ?? [], currentId: () => state.current, currentHost: () => hostId, isOwnHost: id => !hostId || id !== hostId, held,
});

// ports（sessions と current を持つ入力欄の土台）から作る。開いている会話のホストは ports.sessionHost、行は ports.openRemote から
export const portRows = ports => createConversationRows({
  list: () => ports.sessions ?? [], currentId: () => ports.current, currentHost: () => ports.sessionHost?.(ports.current) ?? '',
  isOwnHost: id => isOwnHost(id), held: (id, hostId) => ports.openRemote?.peek(id, hostId),
});
