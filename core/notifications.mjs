// 通知の一覧（受信箱）。通知ボタンの面に出す「あなたに向けた出来事」を、サーバーの DB（notifications 表。core/db.mjs）に残す。
//
// 載せる種類は 5 つだけ:
//   wait    … あなた待ち（承認・質問）。決着したら resolvedAt が付き、既読になる（「承認済み」と弱く出す）
//   failed  … ターンの失敗
//   done    … ターンの完了
//   mention … 人以外の投稿の @あなた
//   call    … チャンネルの通話が始まった（C6。dedupeKey は `call:<チャンネル>:<始まった時刻>:<受け手の uid | owner>`。投稿一覧の既読で既読になる）
//   report  … 人が見ていない実行（ルーティン・bot・委譲の子）のエージェントが、環境・ハーネスの問題（認証切れ・要るファイルが無い・道具が黙って失敗・権限不足）を
//             種類（data.problem。REPORT_CATEGORIES）付きで知らせた（notifications.report → report()）。dedupeKey は `report:<ルーティンの実行 | 会話>:<種類>:<文の写し>`。
//             同じ実行・同じ種類・同じ文の繰り返しは 1 行にまとめ、count を増やす。ルーティンの実行からの報告は、その実行のスレッドを指す（data.routineId・runId）
//   前の版は知らない種類の行も一覧に出す（add だけが種類を確かめる）。画面は @ の行の文で出し、記号は出さない（tests/unit/notification-call.mjs）
// チャンネルの新着・投稿を残さなかったルーティンの実行・委譲の完了は載せない（脇の印・投稿の状態で見える）。
//
// 規則:
//   - 書く側は同じ出来事を何度渡してもよい（dedupeKey が同じなら載せない）。完了は `done:<会話>:<completedAt>`・あなた待ちは `wait:<承認の id>`・メンションは `mention:<投稿の id>`
//   - いま見ている会話で起きたものは、最初から既読で載せる（viewing。その会話を描き終えて見ている画面があるときだけ。core/notify/presence.mjs の showing）
//   - 会話を見た既読（viewSession）は、画面が実際に表示した位置（upTo）までにする。読み込み中・読み込みに失敗した画面の報告では進めない
//   - 既読は通知ごと（readAt）。会話の既読（readAt・markRead）とチャンネルの既読（channels.markRead）が進むと、対応する通知も既読になる（markSession・markChannel）
//   - 上限: 未解決の待ちを除き NOTIFICATION_MAX 件・NOTIFICATION_KEEP_MS（古い方から捨てる）。会話を消す・チャンネルをアーカイブすると、その行も消す
//   - あなた待ちの承認はメモリにしか無く、再起動で消える。起動時に、決着していないあなた待ちを 'cancelled' で決着させる（settleAllWaiting）
//   - 続いている状態のあなた待ち（standing。同期の鍵を待つ PC・始め直しの知らせ）は 1 つの名前に 1 行だけ。dedupeKey は `standing:<名前>:<版>`。
//     版（いちばん新しく届いた時刻）が進めば前の行を消して未読で載せ直し、件数だけ変われば同じ行の件数を直す。0 件になれば消す。起動時の決着から外す
//
//   createNotifications({ dataDir, emit, now }) → Notifications
//     add({ kind, dedupeKey, at, sessionId?, channelId?, viewing?, data }): 行 | null     … null は重複・上限外。新しく載せたら notificationsChanged を出す
//     list({ filter?, before?, limit?, unread?, q? }): { items, unread, waiting, hasMore }（unread: 未読だけ。q: 空白で分けた語が全部入る行だけ）
//     counts(): { unread, waiting }
//     markRead({ ids?, all? }): { changed }
//     markSession(sessionId, upTo, kinds?)・markChannel(channelId, upTo, threadId?)  … 会話・投稿一覧・スレッドの既読に合わせる
//     viewSession(sessionId, upTo)  … その会話を upTo（表示した履歴の時点）まで見た。種類を問わず既読にする
//     settle(dedupeKey, outcome, { answeredBy?, answeredIn? })  … あなた待ちの決着（outcome: allowed | answered | denied | dismissed | cancelled）。answeredBy は答えた人の uid
//     waits({ recipientUid? }): { items, waiting }  … 決着していないあなた待ちの全部（入力欄の上の一覧などの 1 つの元。行の wait に waitInfo の形）
//     settled(ids, { recipientUid? })  … ids のうち決着したあなた待ちの行（画面が前に見ていた待ちの「◇ 回答済み」を出す）
//   受け手（第 2 段 A4）: list・counts・markRead({ all })・markChannel は recipientUid（省けばオーナー）を受ける。
//     オーナーにはほかの人宛ての @ の行（kind 'mention' で recipientUid がある行）を出さない・数えない。emit の件数はオーナーの分。removeKeyPrefix(prefix) で人ごとの行を消す
//   人ごとの形（第 2 段 A3。行の data に置く。画面にはまだ出さない）: recipientUid … 受け手（無ければホストのオーナー。notificationRecipient）、
//     answeredBy … 承認・質問に答えた人の uid（承認のカードの行は決着で消えるので、答えた人はあなた待ちの行に残す）
//     settleAllWaiting(outcome, { except? })・removeSession(id)・removeChannel(id)・removeKeys(dedupeKeys)・close()
//     standing(name, { version, at, data } | null)  … 続いている状態のあなた待ちを置く・直す・消す（null で消す）
//   emit({ type: 'notificationsChanged', unread, waiting }) … 件数が変わったとき（画面のベルの数。リモートの端末にも届く）
//   行（公開）: { id, seq, kind, at, unread, resolvedAt?, outcome?, target: { sessionId?, uuid?, channelId?, threadId?, postId?, settings? },
//                actor?: { kind: 'bot' | 'agent', name, icon? },
//                ask?: 'approval' | 'question' | 'device' | 'syncApproval' | 'syncRecovery' | 'syncRestarted' | 'memoryHalt', count?, title?,
//                channelName?, home?: true（一時チャット）, threadTitle?,
//                todo?: { id, scope: { kind, id } }, todoTitle?,
//                wait?: { ask, place: { kind, id }, askedIn?, source, resolvedAt?, outcome?, answeredIn? } }（kind 'wait' の行だけ。waitInfo）
//     target.settings: 開く設定の面（'sync' / 'remote' / 'memory'）
//   ask: 'todo' は ToDo の項目が人の返事を待っている（external.humanWaiting。返事待ちにした時刻 humanWaitingAt を持つ項目だけ）。dedupeKey は `todo:<持ち主の種類>:<持ち主の id>:<項目の id>:<載せた時刻>`。
//   ToDo の表が正本なので起動時の決着から外し、返事待ちが外れたら 'answered' で決着させる（core/notification-sources.mjs の todoWaits）。
//   前の版が起動時に古い返事待ちへ載せた行は、起動して最初の集め直しの前に消す（adoptTodoWaits）
//   止まりを解く（もう一度・再有効化）と消える。core/memory/learn.mjs）
//   ask: 'device' は新しい端末が PC の画面の承認を待っている（dedupeKey は `wait:device:<申し込みの id>`、title は端末の名前、
//   target.settings は 'remote'）
import crypto from 'node:crypto';
import { openData } from './data-schema.mjs';
import { notificationTable, STANDING_PREFIX } from './db.mjs';
import { POSTING_BOT_KINDS } from './channels/types.mjs';

const DAY = 86_400_000;
export const NOTIFICATION_KINDS = Object.freeze(['wait', 'failed', 'done', 'mention', 'call', 'report']);
/** 無人の実行が出会った環境・ハーネスの問題の種類（kind 'report' の data.problem）。認証・環境・道具・権限・その他 */
export const REPORT_CATEGORIES = Object.freeze(['auth', 'env', 'tool', 'permission', 'other']);
/** 未解決の待ちを除く、残す件数の上限（超えたら古い方から捨てる） */
export const NOTIFICATION_MAX = 200;
/** 残す期間（これより古い行は捨てる） */
export const NOTIFICATION_KEEP_MS = 30 * DAY;
export const NOTIFICATION_PAGE = 50;
export const NOTIFICATION_PAGE_MAX = 100;
/** 絞り込み → 種類。「あなた待ち」（wait）の判定は、ここ（絞り込み）と counts().waiting（core/db.mjs の notifications.counts）の 2 点だけで、
 *  画面（通知の絞り込みと ◆）は notifications.list / count だけを読み、自前で判定しない。入力欄の上の「あなた待ち」の一覧（開いた待ちの 1 つの元）が
 *  main に入ったら、この 2 点をその元の読み出しに置き換える（画面側は変えない） */
const FILTERS = { all: null, wait: ['wait'], mention: ['mention'], done: ['done', 'failed'] };
/** 検索語の上限（空白で分けた語の数・1 語の字数・全体の字数）。通知の一覧の検索は、画面に出る文字列だけを見る */
const SEARCH_TERMS_MAX = 8;
const SEARCH_LENGTH_MAX = 120;
export const searchTerms = (q) => (typeof q === 'string' ? q.slice(0, SEARCH_LENGTH_MAX).split(/\s+/).filter(Boolean).slice(0, SEARCH_TERMS_MAX) : []);
/** 公開の行が、検索語の全部を画面に出る文字列（題・チャンネル名・スレッド名・相手の名前）のどこかに含むか（大文字小文字は区別しない。DB の絞り込みと同じ答え） */
export function matchesSearch(row, terms) {
  if (!terms?.length) return true;
  const text = [row.title, row.channelName, row.threadTitle, row.actor?.name].filter((s) => typeof s === 'string').join('\n').toLowerCase();
  return terms.every((t) => text.includes(t.toLowerCase()));
}

const clip = (s, n) => [...String(s ?? '').replace(/\s+/g, ' ').trim()].slice(0, n).join('');
// recipientUid・answeredBy は人ごとの形（第 2 段 A3）。行の data の JSON に置くので、前の版は知らないキーとして読み飛ばす
// askedIn・answeredIn・placeKind は入力欄の上の「あなた待ち」の形（waitInfo）
const MISSED_KEYS = ['event', 'ringId', 'callId', 'room', 'from', 'anchorId', 'recipientUid'];
const DATA_KEYS = ['uuid', 'threadId', 'postId', 'actor', 'ask', 'title', 'channelName', 'home', 'threadTitle', 'outcome', 'count', 'settings', 'todo', 'todoScope', 'todoTitle', 'answeredBy', 'reply', 'excerpt',
  ...MISSED_KEYS,
  'askedIn', 'answeredIn', 'placeKind', 'relayId', 'problem', 'routineId', 'runId', 'login'];
/** 待ちの場所の種類（placeKind）。会話・bot の DM・チャンネルのスレッド・チャンネルの投稿一覧・設定の面 */
export const WAIT_PLACE_KINDS = Object.freeze(['chat', 'dm', 'thread', 'channel', 'settings']);
/** 決着の言葉（行の outcome）→ 待ちの決着（waitInfo の outcome） */
const WAIT_OUTCOMES = { allowed: 'approved', denied: 'rejected', answered: 'answered', dismissed: 'dismissed', cancelled: 'cancelled' };
/** 場所の鍵（web/message-link.mjs の readMessageLink の place と同じ形。ワークスペースの頭は付けない） */
export const waitPlaceId = ({ sessionId = null, channelId = null, threadId = null } = {}) =>
  channelId ? `c/${channelId}/${threadId ?? ''}` : sessionId ? `s/${sessionId}` : null;
/**
 * あなた待ちの行の、入力欄の上の一覧が使う形（kind 'wait' の行だけ）。
 * { ask: 'approval'|'form'|'text', place: { kind, id }, askedIn?, source: { card } | { todo: { scope, id } }, resolvedAt?, outcome?, answeredIn? }
 * place.id は waitPlaceId（設定の面は 'settings/<面>'）。askedIn・answeredIn は発言の鍵（readMessageLink の key の形）
 */
function waitInfo(r) {
  const d = r.data;
  const ask = d.ask === 'approval' ? 'approval' : d.ask === 'todo' ? 'text' : 'form';
  const place = d.settings ? { kind: 'settings', id: `settings/${d.settings}` }
    : r.channelId ? { kind: WAIT_PLACE_KINDS.includes(d.placeKind) ? d.placeKind : d.threadId ? 'thread' : 'channel', id: waitPlaceId({ channelId: r.channelId, threadId: d.threadId }) }
      : { kind: 'chat', id: waitPlaceId({ sessionId: r.sessionId }) };
  // 承認・質問のカードは承認の id（`wait:<id>` の id）。ほかのカード（コマンド・端末・同期）は行の鍵
  const key = String(r.dedupeKey ?? '');
  const source = d.todo ? { todo: { scope: d.todoScope ?? null, id: d.todo } } : { card: key.startsWith('wait:') ? key.slice('wait:'.length) : key };
  return {
    // 依頼元と委譲先の承認、複数の PC に届く同期の知らせ。中継番号や同期の版をそのまま照合用に渡さない。
    ...(d.relayId || d.settings === 'sync' ? { sharedId: crypto.createHash('sha256').update(d.relayId || key).digest('hex') } : {}),
    ask, place, ...(d.askedIn ? { askedIn: d.askedIn } : {}), source,
    ...(r.resolvedAt != null ? { resolvedAt: r.resolvedAt } : {}),
    ...(d.outcome && WAIT_OUTCOMES[d.outcome] ? { outcome: WAIT_OUTCOMES[d.outcome] } : {}),
    ...(d.answeredIn ? { answeredIn: d.answeredIn } : {}),
  };
}
const UID_KEYS = ['recipientUid', 'answeredBy'];
/** 通知の受け手の uid（data.recipientUid。無ければホストのオーナー = null） */
export function notificationRecipient(data) {
  return typeof data?.recipientUid === 'string' && data.recipientUid ? data.recipientUid : null;
}
const uidOf = (uid) => (typeof uid === 'string' && uid && uid.length <= 128 ? uid : null);

export function createNotifications({ dataDir, channelHold, visible = () => true, restricted = () => false, emit = () => {}, now = Date.now } = {}) {
  let handle = null, table = null;
  const open = () => { if (!table) { handle = openData(dataDir); table = notificationTable(handle.db); } return table; };
  const changed = () => {
    try { emit({ type: 'notificationsChanged', ...counts() }); } catch { /* 画面への知らせの失敗で保存を戻さない */ }
  };
  // 受け手を渡さなければホストのオーナー（ほかの人宛ての @ の行は数えない。画面のベルの数は今までと同じ）
  const allowed = row => row && (!restricted() || visible(row));
  const listed = options => restricted() ? open().list({ ...options, limit: -1 }).filter(visible) : open().list(options);
  function counts(recipientUid = null) {
    const uid = uidOf(recipientUid);
    if (restricted()) return {
      unread: listed({ recipientUid: uid, unread: true }).length,
      waiting: open().openWaits(uid).filter(visible).length,
    };
    const { unread, waiting } = open().counts(uid);
    return { unread, waiting };
  }

  const publicRow = (r) => ({
    id: r.id, seq: r.seq, kind: r.kind, at: r.at, unread: r.readAt == null,
    ...(r.kind === 'call' && r.data.event === 'missed'
      ? Object.fromEntries(MISSED_KEYS.filter(key => key in r.data).map(key => [key, r.data[key]])) : {}),
    ...(r.resolvedAt != null ? { resolvedAt: r.resolvedAt } : {}),
    ...(r.data.outcome ? { outcome: r.data.outcome } : {}),
    target: {
      ...(r.sessionId ? { sessionId: r.sessionId } : {}), ...(r.data.uuid ? { uuid: r.data.uuid } : {}),
      ...(r.channelId ? { channelId: r.channelId } : {}), ...(r.data.threadId ? { threadId: r.data.threadId } : {}), ...(r.data.postId ? { postId: r.data.postId } : {}),
      ...(r.data.settings ? { settings: r.data.settings } : {}),
    },
    ...(r.data.actor ? { actor: r.data.actor } : {}), ...(r.data.ask ? { ask: r.data.ask } : {}), ...(Number.isFinite(r.data.count) ? { count: r.data.count } : {}),
    ...(r.data.title ? { title: r.data.title } : {}), ...(r.data.channelName ? { channelName: r.data.channelName } : {}), ...(r.data.home ? { home: true } : {}), ...(r.data.threadTitle ? { threadTitle: r.data.threadTitle } : {}),
    ...(r.data.reply === true ? { reply: true } : {}), ...(r.data.excerpt !== undefined ? { excerpt: r.data.excerpt } : {}),
    ...(r.data.todo ? { todo: { id: r.data.todo, ...(r.data.todoScope ? { scope: r.data.todoScope } : {}) } } : {}), ...(r.data.todoTitle ? { todoTitle: r.data.todoTitle } : {}),
    ...(r.kind === 'wait' ? { wait: waitInfo(r) } : {}),
    ...(r.kind === 'report' ? { problem: REPORT_CATEGORIES.includes(r.data.problem) ? r.data.problem : 'other', ...(r.data.routineId ? { routineId: r.data.routineId } : {}), ...(r.data.runId ? { runId: r.data.runId } : {}) } : {}),
    // 接続先のログイン切れの行（kind 'failed'）。1 接続先 1 行に、止まった返事の数・切り替えた先・ログインし直したかをまとめる
    ...(r.kind === 'failed' && r.data.login ? { login: r.data.login } : {}),
  });

  const keptData = (data) => {
    const kept = {};
    for (const key of DATA_KEYS) if (data[key] !== undefined && data[key] !== null && data[key] !== '') kept[key] = data[key];
    for (const key of ['title', 'channelName', 'threadTitle']) if (kept[key]) kept[key] = clip(kept[key], 120);
    // ToDo の題は字数の上限が無い。通知の行に写すのは 1 行に出す分だけ（項目の題は変えない）
    if (kept.todoTitle) kept.todoTitle = clip(kept.todoTitle, 200);
    if (kept.excerpt) kept.excerpt = clip(kept.excerpt, 120);
    if (kept.reply !== undefined && kept.reply !== true) delete kept.reply;
    if (kept.todo) kept.todo = clip(kept.todo, 80);
    for (const key of ['askedIn', 'answeredIn']) if (kept[key] !== undefined) { if (typeof kept[key] === 'string' && kept[key].length <= 400) continue; delete kept[key]; }
    if (kept.placeKind !== undefined && !WAIT_PLACE_KINDS.includes(kept.placeKind)) delete kept.placeKind;
    if (kept.todoScope) kept.todoScope = { kind: clip(kept.todoScope.kind, 16), id: clip(kept.todoScope.id, 200) };
    if (kept.actor) kept.actor = { kind: kept.actor.kind, name: clip(kept.actor.name, 60), ...(kept.actor.icon ? { icon: clip(kept.actor.icon, 16) } : {}) };
    for (const key of UID_KEYS) if (kept[key] !== undefined && !(typeof kept[key] === 'string' && kept[key].length <= 128)) delete kept[key];
    for (const key of ['routineId', 'runId']) if (kept[key] !== undefined && !(typeof kept[key] === 'string' && kept[key].length <= 128)) delete kept[key];
    if (kept.problem !== undefined && !REPORT_CATEGORIES.includes(kept.problem)) delete kept.problem;
    if (kept.login !== undefined) {
      const l = kept.login;
      if (!l || typeof l !== 'object' || typeof l.backend !== 'string' || !l.backend) delete kept.login;
      else kept.login = { backend: clip(l.backend, 40), account: clip(typeof l.account === 'string' ? l.account : '', 200), name: clip(typeof l.name === 'string' ? l.name : '', 120),
        ...(Number.isFinite(l.stopped) && l.stopped > 0 ? { stopped: Math.trunc(l.stopped) } : {}),
        ...(typeof l.switchedTo === 'string' && l.switchedTo ? { switchedTo: clip(l.switchedTo, 120) } : {}),
        ...(l.reloggedIn === true ? { reloggedIn: true } : {}), ...(Number.isFinite(l.at) ? { at: l.at } : {}) };
    }
    return kept;
  };

  const api = {
    add({ kind, dedupeKey, at, sessionId = null, channelId = null, viewing = false, data = {} }) {
      if (!NOTIFICATION_KINDS.includes(kind) || typeof dedupeKey !== 'string' || !dedupeKey) throw new Error('notification needs a kind and a dedupeKey');
      const t = now();
      const when = Number.isFinite(at) ? at : t;
      if (when < t - NOTIFICATION_KEEP_MS) return null;
      const kept = keptData(data);
      if (channelId && channelHold) kept.hold = channelHold(channelId);
      if (kept.reply === true && channelId) {
        const rows = open().unreadReplies(channelId, kept.threadId ?? null).filter(allowed);
        if (rows.some((row) => row.dedupeKey === dedupeKey)) return null;
        const row = rows[0];
        if (row) {
          const readAt = viewing ? t : row.readAt;
          for (const extra of rows.slice(1)) open().removeId(extra.id);
          open().refresh(row.id, { dedupeKey, at: when, sessionId, channelId, readAt, data: kept });
          open().prune(t - NOTIFICATION_KEEP_MS, NOTIFICATION_MAX);
          changed();
          return publicRow(open().get(row.id));
        }
      }
      const row = { id: `n_${crypto.randomBytes(6).toString('hex')}`, dedupeKey, kind, at: when, sessionId, channelId, readAt: viewing ? t : null, data: kept };
      const added = open().insert(row);
      if (!added) return null;
      open().prune(t - NOTIFICATION_KEEP_MS, NOTIFICATION_MAX);
      changed();
      return publicRow({ ...row, seq: 0, resolvedAt: null });
    },

    /**
     * 無人の実行からの問題の報告（kind 'report'）。scope は同じ問題をまとめる単位（ルーティンの runId・会話の id。無ければ 'host'）。
     * 同じ scope・種類・文（空白と大文字小文字を除いた写し）はもう 1 行に載っていれば載せず、その行の count を増やす。載せた行（繰り返しなら更新した行）を返す
     */
    report({ category, summary, scope = null, sessionId = null, channelId = null, threadId = null, routineId = null, runId = null, actor = null, at } = {}) {
      const problem = REPORT_CATEGORIES.includes(category) ? category : 'other';
      const title = clip(summary, 120);
      if (!title) throw new Error('a report needs a summary');
      const digest = crypto.createHash('sha1').update(title.toLowerCase().replace(/\s+/g, '')).digest('hex').slice(0, 12);
      const dedupeKey = `report:${scope || 'host'}:${problem}:${digest}`;
      const was = open().byDedupeKey(dedupeKey);
      if (was) {
        const data = { ...was.data, count: (Number.isFinite(was.data.count) ? was.data.count : 1) + 1 };
        open().updateData(dedupeKey, data);
        changed();
        return publicRow({ ...was, data });
      }
      return api.add({ kind: 'report', dedupeKey, at, sessionId, channelId,
        data: { problem, title, count: 1, ...(threadId ? { threadId } : {}), ...(routineId ? { routineId } : {}), ...(runId ? { runId } : {}), ...(actor ? { actor } : {}) } });
    },

    /** recipientUid: 受け手（第 2 段 A4。省けばホストのオーナー。ほかの人宛ての @ の行は出さない） */
    list({ filter = 'all', before = null, limit = NOTIFICATION_PAGE, recipientUid = null, unread = false, q = null } = {}) {
      const kinds = Object.hasOwn(FILTERS, filter) ? FILTERS[filter] : null;
      const size = Math.min(Math.max(Math.trunc(limit) || NOTIFICATION_PAGE, 1), NOTIFICATION_PAGE_MAX);
      const uid = uidOf(recipientUid);
      const rows = listed({ kinds, before: Number.isFinite(before) ? before : null, limit: size + 1, recipientUid: uid, unread: unread === true, terms: searchTerms(q) });
      return { items: rows.slice(0, size).map(publicRow), hasMore: rows.length > size, ...counts(uid) };
    },
    counts, changed,
    /**
     * 決着していないあなた待ちの全部（入力欄の上の一覧・脇の ◆・ToDo の ◆・通知の画面の「あなた待ち」の 1 つの元）。新しいものが先。
     * waiting は items の数（counts().waiting と同じ数え方）
     */
    waits({ recipientUid = null } = {}) {
      const items = open().openWaits(uidOf(recipientUid)).filter(allowed).map(publicRow);
      return { items, waiting: items.length };
    },
    /**
     * ids のうち、決着したあなた待ちの行（公開の形。wait.outcome を持つ）。画面が前に見ていた待ちの決着（「◇ 回答済み」）を出すために使う。
     * 受け手が違う行・待ちでない行・まだ開いている行は返さない
     */
    settled(ids, { recipientUid = null } = {}) {
      const uid = uidOf(recipientUid);
      const out = [];
      for (const id of Array.isArray(ids) ? ids.slice(0, 100) : []) {
        const r = typeof id === 'string' && id ? open().get(id) : null;
        if (allowed(r) && r.kind === 'wait' && r.resolvedAt != null && notificationRecipient(r.data) === uid) out.push(publicRow(r));
      }
      return out;
    },
    /** id の行（内部の形）。無ければ null */
    row(id) { const row = typeof id === 'string' && id ? open().get(id) : null; return allowed(row) ? row : null; },
    /** dedupeKey の行（内部の形）。無ければ null */
    rowByKey(dedupeKey) { return typeof dedupeKey === 'string' && dedupeKey ? open().byDedupeKey(dedupeKey) : null; },
    /** dedupeKey が prefix で始まる行（内部の形。古い順） */
    rowsByKeyPrefix(prefix) { return typeof prefix === 'string' && prefix ? open().byKeyPrefix(prefix) : []; },

    markRead({ ids = null, all = false, recipientUid = null } = {}) {
      const t = now();
      if (restricted()) {
        ids = all ? listed({ recipientUid: uidOf(recipientUid), unread: true }).map(row => row.id)
          : Array.isArray(ids) ? ids.filter(id => api.row(id)) : [];
        all = false;
      }
      const n = all ? open().markAll(t, uidOf(recipientUid)) : open().markIds(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [], t);
      if (n) changed();
      return { changed: n };
    },
    /** 会話の既読（readAt）が upTo まで進んだ。その会話の完了・失敗の通知（at = completedAt）を既読にする。kinds を渡せば種類を絞る */
    markSession(sessionId, upTo, kinds = ['done', 'failed']) {
      if (typeof sessionId !== 'string' || !Number.isFinite(upTo)) return 0;
      const n = open().markSession(sessionId, upTo, now(), kinds);
      if (n) changed();
      return n;
    },
    /** その会話を upTo（画面が実際に表示した履歴の時点）まで見た（presence の shownAt）。承認・質問・完了・失敗・メンションを upTo までまとめて既読にする */
    viewSession(sessionId, upTo) {
      if (typeof sessionId !== 'string' || !sessionId || !Number.isFinite(upTo)) return 0;
      const n = open().markSession(sessionId, upTo, now(), null);
      if (n) changed();
      return n;
    },
    /** 指定したスレッド、または投稿一覧の通知を upTo まで既読にする。recipientUid: 読んだ人（省けばオーナー。その人宛ての行だけ進める） */
    markChannel(channelId, upTo, threadId, recipientUid = null) {
      if (typeof channelId !== 'string' || !Number.isFinite(upTo)) return 0;
      const n = open().markChannel(channelId, upTo, now(), threadId, uidOf(recipientUid));
      if (n) changed();
      return n;
    },

    /** answeredBy: 答えた人の uid（分かるときだけ。data に残す）。answeredIn: 答えた発言の鍵（文字の質問を発言で答えたとき） */
    settle(dedupeKey, outcome, { answeredBy = null, answeredIn = null } = {}) {
      const extra = {
        ...(typeof answeredBy === 'string' && answeredBy && answeredBy.length <= 128 ? { answeredBy } : {}),
        ...(typeof answeredIn === 'string' && answeredIn && answeredIn.length <= 400 ? { answeredIn } : {}),
      };
      if (!open().resolve(dedupeKey, now(), outcome, extra)) return false;
      changed();
      return true;
    },
    /**
     * 既にあるあなた待ちの行を、決着済みなら同じ行のまま開き直す（再起動で作り直したリモート中継の承認など）。
     * 同じ dedupeKey のあなた待ちが既にあれば true（通知を重ねない）。無ければ false
     */
    reopen(dedupeKey) {
      const was = open().byDedupeKey(dedupeKey);
      if (!was || was.kind !== 'wait') return false;
      if (was.resolvedAt == null) return true;
      if (!open().reopen(dedupeKey)) return false;
      changed();
      return true;
    },
    /** except: 残す承認の id（付け直すターンの承認。無停止の更新 2b-6）。その id のあなた待ちの行は決着させない */
    settleAllWaiting(outcome = 'cancelled', { except = [] } = {}) {
      const n = open().resolveAllWaiting(now(), outcome, new Set([...except].map(id => `wait:${id}`)));
      if (n) changed();
      return n;
    },
    /**
     * 続いている状態のあなた待ち（1 つの名前に 1 行）。state: { version, at, data } で置く・直す、null で消す。
     * version が前と同じなら data だけ直す（既読はそのまま）。違えば前の行を消して未読で載せ直す。at が残す期間より古ければ今の時刻で載せる
     */
    standing(name, state) {
      const prefix = `${STANDING_PREFIX}${name}:`;
      if (!state) { const n = open().removeByKeyPrefix(prefix); if (n) changed(); return null; }
      const key = `${prefix}${state.version}`;
      const data = keptData(state.data ?? {});
      const was = open().byDedupeKey(key);
      if (was) {
        if (JSON.stringify(was.data) === JSON.stringify(data)) return publicRow(was);
        open().updateData(key, data);
        changed();
        return publicRow({ ...was, data });
      }
      const removed = open().removeByKeyPrefix(prefix);
      const t = now();
      const at = Number.isFinite(state.at) && state.at >= t - NOTIFICATION_KEEP_MS ? state.at : t;
      const row = api.add({ kind: 'wait', dedupeKey: key, at, data });
      if (!row && removed) changed();
      return row;
    },
    /** 決着していないあなた待ちのうち、dedupeKey が prefix で始まる行（内部の形: { dedupeKey, sessionId, channelId, data, ... }） */
    openWaits(prefix) { return open().openWaitsByKeyPrefix(prefix); },
    /** 行の data を差し替える（既読・決着は触らない）。中身が同じなら書かない。変えたら true */
    updateData(dedupeKey, data) {
      const was = open().byDedupeKey(dedupeKey);
      const kept = keptData(data ?? {});
      if (!was || JSON.stringify(was.data) === JSON.stringify(kept)) return false;
      open().updateData(dedupeKey, kept);
      changed();
      return true;
    },
    removeSession(sessionId) { const n = open().removeSession(sessionId); if (n) changed(); return n; },
    /** dedupeKey の行を消す（起きなかった出来事の行。前の版が起動時に載せた ToDo の返事待ち）。消した件数を返す */
    removeKeys(keys) {
      let n = 0;
      for (const key of keys) n += open().removeKey(key);
      if (n) changed();
      return n;
    },
    /** dedupeKey が prefix で始まる行を消す（投稿を消したときの、人ごとの @ の行 `mention:<投稿>:<uid>`）。消した件数を返す */
    removeKeyPrefix(prefix) {
      if (typeof prefix !== 'string' || !prefix) return 0;
      const n = open().removeByKeyPrefix(prefix);
      if (n) changed();
      return n;
    },
    removeChannel(channelId) { const n = open().removeChannel(channelId); if (n) changed(); return n; },
    /** DB の接続を離す（データ置き場を消す前。以後に呼べば開き直す） */
    close() { handle?.release(); handle = null; table = null; },
  };
  return api;
}

/**
 * 受信箱を 1 人の受け手に結ぶ（第 2 段 B1-5。共有ホストのメンバーの画面・その人の知らせの件数）。
 * list・counts・markRead・markChannel・waits・settled・dismiss は、その人宛ての行だけを見る・数える・進める。ほかの口（markSession など）は元のまま。
 * uid が分からない（空・形が違う）ときは空の受信箱（オーナーの行へ落とさない）
 * @param {ReturnType<typeof createNotifications>} inbox
 * @param {string} recipientUid
 */
export function inboxForRecipient(inbox, recipientUid) {
  if (uidOf(recipientUid) === null) {
    const none = { unread: 0, waiting: 0 };
    return { ...inbox, list: () => ({ items: [], hasMore: false, ...none }), counts: () => ({ ...none }),
      markRead: () => ({ changed: 0 }), markChannel: () => 0, markSession: () => 0, viewSession: () => 0,
      waits: () => ({ items: [], waiting: 0 }), settled: () => [], dismiss: () => false };
  }
  return {
    ...inbox,
    list: (opts = {}) => inbox.list({ ...opts, recipientUid }),
    counts: () => inbox.counts(recipientUid),
    // ids の既読は元の受信箱が受け手を見ない（markIds）ので、その人宛ての行の id だけを渡す
    markRead: ({ ids = null, all = false } = {}) => {
      if (all) return inbox.markRead({ all: true, recipientUid });
      const named = new Set(Array.isArray(ids) ? ids : []);
      const mine = [];
      for (let before = null; ;) {
        const page = inbox.list({ filter: 'all', before, limit: NOTIFICATION_PAGE_MAX, recipientUid });
        for (const row of page.items) if (named.has(row.id)) mine.push(row.id);
        before = page.items.at(-1)?.seq;
        if (!page.hasMore || before == null) break;
      }
      return mine.length ? inbox.markRead({ ids: mine }) : { changed: 0 };
    },
    markChannel: (channelId, upTo, threadId) => inbox.markChannel(channelId, upTo, threadId, recipientUid),
    // あなた待ち（入力欄の上の一覧の元）もその人宛ての行だけ。「答えずに外す」はその人宛ての開いた待ちだけを外す
    waits: () => inbox.waits({ recipientUid }),
    settled: (ids) => inbox.settled(ids, { recipientUid }),
    dismiss: (id) => (inbox.waits({ recipientUid }).items.some((r) => r.id === id) ? inbox.dismiss?.(id) ?? false : false),
  };
}

/**
 * ターンの終わりを会話の状態から作る材料。bot の会話の完了は、スレッド・DM・ルーティンの実行で投稿が残ったとき（channelPost）だけ載せる。
 * 隠れた会話・委譲の子は載せない（今の通知の規則）。載せるなら 'done' | 'failed'、載せないなら null
 */
export function completionKind({ outcome, bot = null, delegation = null, hiddenKinds = new Set(), channelPost = null }) {
  if (delegation) return null;
  if (bot && hiddenKinds.has(bot.kind)) return null;
  if (outcome === 'error') return 'failed';
  if (outcome === 'ok') return !bot || (channelPost && POSTING_BOT_KINDS.has(bot.kind)) ? 'done' : null;
  return null;
}

/** 承認の決着（settle に渡された答え）→ 通知の outcome */
export function permissionOutcome(answer, { kind = 'tool' } = {}) {
  if (answer?.messageKey) return 'cancelled';   // ターンの終了・中断・取り下げ（aborted・turnEnded など）
  if (answer?.allow !== true) return 'denied';
  return kind === 'question' ? 'answered' : 'allowed';
}
