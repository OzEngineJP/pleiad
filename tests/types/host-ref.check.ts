// 宛先の型の確かめ（tsc だけが読む。実行はしない）。
// HostId は文字列そのものでは作れず、hostIdOf / conversationRef / channelRef を通したものだけが宛先になる。
import { conversationRef, channelRef, hostIdOf, placeKey, ownHostId } from '../../web/host-ref.mjs';
import type { HostId, ConversationRef, ChannelRef } from '../../web/host-ref.mjs';

declare function sendTo(at: ConversationRef, text: string): void;
declare function openChannel(at: ChannelRef): void;
declare function readOn(hostId: HostId, op: string): void;

const host: HostId = hostIdOf('abcdefghijklmnopqrstuvwxyz');
readOn(host, 'chats.list');
readOn(ownHostId(), 'chats.list');
sendTo(conversationRef(host, 's-1'), 'hello');
openChannel(channelRef(host, 'ch-1'));
placeKey(host, 's-1');

// @ts-expect-error 素の文字列は宛先にならない（'local' のような別名を宛先にできない）
readOn('local', 'chats.list');
// @ts-expect-error 会話の宛先は ConversationRef だけ。id の文字列では送れない
sendTo('s-1', 'hello');
// @ts-expect-error チャンネルの宛先に会話の宛先は使えない
openChannel(conversationRef(host, 's-1'));
// @ts-expect-error ホストの無い会話の宛先は作れない
const noHost: ConversationRef = { sessionId: 's-1' };
void noHost;
