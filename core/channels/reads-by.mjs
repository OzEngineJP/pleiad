// 人ごとの既読（ホストのオーナー以外の人。第 2 段 A3）。保存は SQLite の後から足す表 channel_reads_by・channel_thread_reads_by（core/db.mjs の personReadTable）。
// オーナーの既読は今までどおり channels/index.json の reads と channel_threads.read_at（store.mjs・threads.mjs）で、ここには書かない。
// 前の版は表を知らないので触らない（index.json を書き直しても、ここの既読は消えない）。
//
//   createPersonReads({ dataDir }) →
//     channelRead(uid, channelId): { readAt, mentionAt } | null
//     markChannel(uid, channelId, readAt, mentionAt): { readAt, mentionAt }   … 進める向きにだけ動く
//     threadRead(uid, threadKey): number | null
//     markThread(uid, channelId, threadKey, readAt): number
//     allOf(uid): { channels, threads }
//     removeChannel(channelId)・close()
// 招かれた時より前を既読として読むのは呼ぶ側（service.mjs の readPosition・markRead。types.mjs の personReadFloor）
import { openData } from '../data-schema.mjs';
import { personReadTable } from '../db.mjs';

const checkUid = (uid) => { if (typeof uid !== 'string' || !uid || uid.length > 128) throw new Error('uid must be a non-empty string'); return uid; };
const checkAt = (at) => { if (!(Number.isFinite(at) && at >= 0)) throw new Error('read time must be a number'); return at; };

export function createPersonReads({ dataDir }) {
  let handle = null, table = null;
  // 表は最初に使うときに開く（オーナー 1 人の間は誰も書かないので、DB に触らない）
  const open = () => { if (!table) { handle = openData(dataDir); table = personReadTable(handle.db); } return table; };
  return {
    channelRead: (uid, channelId) => open().channel(checkUid(uid), channelId),
    markChannel(uid, channelId, readAt, mentionAt = readAt) {
      open().markChannel(checkUid(uid), channelId, checkAt(readAt), checkAt(mentionAt));
      return open().channel(uid, channelId);
    },
    threadRead: (uid, key) => open().thread(checkUid(uid), key),
    markThread(uid, channelId, key, readAt) {
      open().markThread(checkUid(uid), channelId, key, checkAt(readAt));
      return open().thread(uid, key);
    },
    allOf: (uid) => open().allOf(checkUid(uid)),
    // チャンネルを消したとき。前の起動で書いた行も消すので、まだ開いていなくても開く
    removeChannel: (channelId) => open().removeChannel(channelId),
    close() { handle?.release(); handle = null; table = null; },
  };
}
