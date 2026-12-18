// スマホ（離れた端末）への通知の判定・暗号・取り消し（core/notify/*）。ネットワークは使わない。
// 種類・抑制（見ている会話・古さ・短さ）・取り消し、暗号化と復号の往復、固定長、Android と共有する例（tests/remote/notify-vectors.json）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { sealNotice, normalizeNotice, parseNotifyKey, BLOB_BYTES, PLAIN_BYTES } from '../../core/notify/crypto.mjs';
import { openNotice, generateNotifyKey } from '../lib/notify-crypto.mjs';
import { decideSend, relayReachable, normalizeDeviceSettings, normalizePcSettings, isViewed, ttlFor, SHORT_TURN_MS, STALE_DONE_MS, PRESENCE_TTL_MS, DEFAULT_DEVICE_SETTINGS } from '../../core/notify/policy.mjs';
import { createPresence } from '../../core/notify/presence.mjs';
import { notifyPairedUid } from '../../core/remote/connector.mjs';
import { createPushNotifier } from '../../core/notify/notifier.mjs';
import { createCallFakes, fixtures } from '../lib/call-contract.mjs';
import { CALL_VERSION } from '../../core/call/contract.mjs';
import { bindAndroidCalls } from '../../web/ui/call/android.mjs';
import { createNotifySettings } from '../../core/notify/settings.mjs';
import { createCompletionNotices } from '../../core/completion-notices.mjs';

export const name = 'push-notify';
export const title = 'スマホへの通知: 種類・抑制（見ている会話・古さ・短さ）・取り消し・暗号の往復と固定長・完了と失敗の保留';

const HOST = 'abcdefghijklmnopqrstuvwxyz';
const ids = { hostId: HOST, deviceId: 'dPhone' };

export default async function (t) {
  // ── 暗号 ──
  const key = generateNotifyKey();
  const base = { kind: 'done', seq: 11, at: 1000, hostId: HOST, host: 'main-pc', session: 's1', title: 'ログの検索を計測する' };
  const blob = sealNotice(key, ids, base);
  t.ok('暗号文は固定の大きさ（種類・題の長さで変わらない）', Buffer.from(blob, 'base64url').length === BLOB_BYTES
    && Buffer.from(sealNotice(key, ids, { ...base, kind: 'cancel', cancel: 'seen', title: '' }), 'base64url').length === BLOB_BYTES
    && Buffer.from(sealNotice(key, ids, { ...base, title: 'あ'.repeat(500) }), 'base64url').length === BLOB_BYTES);
  const opened = openNotice(key, ids, blob);
  t.ok('同じ鍵・hostId・deviceId で復号でき、中身が往復する', opened?.kind === 'done' && opened.title === base.title && opened.seq === 11 && opened.host === 'main-pc' && opened.session === 's1' && opened.v === 1);
  t.ok('同じ内容でも暗号文は毎回違う（nonce）', sealNotice(key, ids, base) !== blob);
  t.ok('平文の中身（会話名・種類）は暗号文に現れない', !Buffer.from(blob, 'base64url').toString('latin1').includes('main-pc') && !Buffer.from(blob, 'base64url').toString('latin1').includes('done'));
  t.ok('別の鍵では開けない', openNotice(generateNotifyKey(), ids, blob) === null);
  t.ok('別のホスト・別の端末への付け替えでは開けない（AAD）', openNotice(key, { ...ids, hostId: 'zzzzzzzzzzzzzzzzzzzzzzzzzz' }, blob) === null && openNotice(key, { ...ids, deviceId: 'dOther' }, blob) === null);
  const flipped = Buffer.from(blob, 'base64url'); flipped[40] ^= 1;
  t.ok('改ざんされた暗号文は開けない', openNotice(key, ids, flipped.toString('base64url')) === null);
  t.ok('大きさの違う入力・壊れた入力は null', openNotice(key, ids, 'abc') === null && openNotice(key, ids, '') === null && openNotice(key, ids, null) === null);
  const long = openNotice(key, ids, sealNotice(key, ids, { ...base, title: 'あ'.repeat(500), host: 'h'.repeat(300) }));
  t.ok('長い会話名・ホスト名は収まるまで詰める', long && [...long.title].length <= 120 && [...long.host].length <= 48);
  let bad = 0;
  for (const n of [{ ...base, kind: 'bogus' }, { ...base, seq: 0 }, { ...base, kind: 'cancel' }, null]) { try { normalizeNotice(n); } catch { bad++; } }
  t.ok('種類・通し番号・取り消しの対象が不正なら投げる', bad === 4);
  t.ok('通知鍵は base64url の 32 バイトだけ', parseNotifyKey(key.toString('base64url'))?.equals(key) && parseNotifyKey('short') === null && parseNotifyKey(123) === null && PLAIN_BYTES === 512);

  // Android と共有する例
  const vec = JSON.parse(await fs.readFile(new URL('../remote/notify-vectors.json', import.meta.url), 'utf8'));
  const vkey = Buffer.from(vec.key, 'hex');
  const vids = { hostId: vec.hostId, deviceId: vec.deviceId };
  t.ok('共有の例（Android も読む）が今の実装で復号できる', vec.cases.length >= 5 && vec.cases.every(c => {
    const n = openNotice(vkey, vids, c.blob);
    return n && JSON.stringify(n) === JSON.stringify(c.notice);
  }));
  t.ok('共有の例を同じ nonce で作り直すと同じ暗号文になる', vec.cases.every(c => sealNotice(vkey, vids, c.notice, { nonce: Buffer.from(c.nonce, 'hex') }) === c.blob));

  // ── 設定の形 ──
  t.ok('端末の設定の既定: 切・返事待ち/失敗/完了は入・ロック画面の会話名は切・PC で見ていれば送らないは入',
    JSON.stringify(normalizeDeviceSettings({})) === JSON.stringify({ enabled: false, reply: true, failed: true, done: true, lockNames: false, skipPc: true }));
  t.ok('端末の設定は真偽だけを受け、知らない項目は捨てる', JSON.stringify(normalizeDeviceSettings({ enabled: 'yes', reply: false, extra: 1 })) === JSON.stringify({ ...DEFAULT_DEVICE_SETTINGS, reply: false }));
  t.ok('PC の設定の既定は 3 つとも入', JSON.stringify(normalizePcSettings(undefined)) === JSON.stringify({ done: true, reply: true, failed: true }));
  t.ok('寿命: 完了は 2 分、ほかは長い', ttlFor('done') === STALE_DONE_MS && ttlFor('approval') > STALE_DONE_MS && ttlFor('cancel') > STALE_DONE_MS);

  // ── スマホへ届く道（設定 › 通知の「中継につながっていません」）──
  const link = state => ({ state });
  t.ok('relayReachable: 自前の中継がつながっていれば true', relayReachable({ connection: link('connected'), links: { own: link('connected'), plus: link('disabled') } }));
  t.ok('relayReachable: Plus 経由だけつながっていても true（自前の中継が無効でも）', relayReachable({ connection: link('disabled'), links: { own: link('disabled'), plus: link('connected') } }));
  t.ok('relayReachable: どちらも切れていれば false', !relayReachable({ connection: link('error'), links: { own: link('error'), plus: link('retrying') } }) && !relayReachable(null));
  t.ok('relayReachable: links の無い古い形は connection だけ見る', relayReachable({ connection: link('connected') }) && !relayReachable({ connection: link('connecting') }));

  // ── 判定 ──
  const now = 1_000_000;
  const device = (over = {}, id = 'dPhone') => ({ id, muted: false, settings: { ...DEFAULT_DEVICE_SETTINGS, enabled: true, ...over } });
  const decide = (kind, over = {}, extra = {}) => decideSend({ kind, device: device(over), sessionId: 's1', completedAt: now - 1000, durationMs: 60_000, presence: [], now, ...extra });
  t.ok('通知が切の端末には送らない', decide('approval', { enabled: false }).reason === 'off');
  t.ok('ホスト側で止めた端末には送らない', decideSend({ kind: 'done', device: { ...device(), muted: true }, sessionId: 's1', presence: [], now }).reason === 'muted');
  t.ok('返事が要るとき（承認・質問）は reply の設定に従う', decide('approval').send && decide('question').send && !decide('approval', { reply: false }).send && !decide('question', { reply: false }).send);
  t.ok('失敗は failed の設定に従う', decide('failed').send && !decide('failed', { failed: false }).send);
  t.ok('送信予定を過ぎて送らなかった通知は失敗通知の設定に従う', decide('scheduleMissed').send && !decide('scheduleMissed', { failed: false }).send);
  t.ok('完了は done の設定に従う', decide('done').send && !decide('done', { done: false }).send);
  t.ok('知らない種類は送らない', decide('weird').reason === 'kind');
  t.ok('2 分より古い完了は送らない（失敗・返事待ちには効かない）', decide('done', {}, { completedAt: now - STALE_DONE_MS - 1 }).reason === 'stale'
    && decide('done', {}, { completedAt: now - STALE_DONE_MS }).send && decide('failed', {}, { completedAt: now - STALE_DONE_MS * 5 }).send);
  t.ok('30 秒未満のターンの完了は送らない（失敗には効かない）', decide('done', {}, { durationMs: SHORT_TURN_MS - 1 }).reason === 'short'
    && decide('done', {}, { durationMs: SHORT_TURN_MS }).send && decide('failed', {}, { durationMs: 1000 }).send);
  t.ok('短さの下限は差し替えられる（試験用）', decide('done', {}, { durationMs: 1000, shortTurnMs: 0 }).send);
  const seen = (over = {}) => ({ deviceId: null, visible: true, sessionId: 's1', at: now - 1000, ...over });
  t.ok('PC（端末でない画面）がその会話を見ていれば送らない（既定）', decide('approval', {}, { presence: [seen()] }).reason === 'viewing' && decide('done', {}, { presence: [seen()] }).reason === 'viewing');
  t.ok('PC で見ていても、設定を切れば送る', decide('approval', { skipPc: false }, { presence: [seen()] }).send);
  t.ok('その端末自身の画面が見ていれば、設定によらず送らない', decide('approval', { skipPc: false }, { presence: [seen({ deviceId: 'dPhone' })] }).reason === 'viewing');
  t.ok('別の会話を見ている・見えていない・古い印は数えない', decide('approval', {}, { presence: [seen({ sessionId: 's2' }), seen({ visible: false }), seen({ at: now - PRESENCE_TTL_MS - 1 })] }).send);
  t.ok('別の端末が見ている会話も、設定が許すなら送らない（その端末自身ではないので skipPc に従う）',
    isViewed([seen({ deviceId: 'dTablet' })], { sessionId: 's1', deviceId: 'dPhone', skipOthers: true, now })
    && !isViewed([seen({ deviceId: 'dTablet' })], { sessionId: 's1', deviceId: 'dPhone', skipOthers: false, now }));

  // ── presence ──
  let clock = 5000;
  const presence = createPresence({ now: () => clock });
  const wsA = {}, wsB = {};
  presence.set(wsA, { visible: true, sessionId: 's1' });
  presence.set(wsB, { deviceId: 'dPhone', platform: 'android', visible: false, sessionId: 's1' });
  t.ok('presence: 可視でその会話を開いている印だけが見ている', presence.viewing('s1') && presence.entries().length === 2);
  clock += PRESENCE_TTL_MS + 1;
  t.ok('presence: 更新が無い印は期限で消える', !presence.viewing('s1') && presence.entries().length === 0);
  presence.set(wsA, { visible: true, sessionId: 's1' });
  presence.clear(wsA);
  t.ok('presence: 接続を閉じたら消える', presence.entries().length === 0);
  presence.set(wsA, { visible: true, sessionId: '' });
  t.ok('presence: 会話が空なら見ていない', !presence.viewing(''));
  // 窓口（main / modal）ごとに 1 つの印。作業のダイアログが映す子の会話も、見ている会話に数える
  presence.set(wsA, { visible: true, sessionId: 's1' });
  presence.set(wsA, { visible: true, sessionId: 's9', slot: 'modal' });
  t.ok('presence: 窓口が 2 つなら、どちらの会話も見ている', presence.viewing('s1') && presence.viewing('s9') && presence.entries().length === 2);
  presence.set(wsA, { visible: false, sessionId: 's9', slot: 'modal' });
  t.ok('presence: modal の印を外しても main の印は残る', presence.viewing('s1') && !presence.viewing('s9'));
  presence.set(wsA, { visible: true, sessionId: 's9', slot: 'modal' });
  clock += PRESENCE_TTL_MS - 1;
  presence.set(wsA, { visible: true, sessionId: 's1' });
  clock += 2;
  t.ok('presence: 期限は窓口ごと（更新が無い modal の印だけ消える）', presence.viewing('s1') && !presence.viewing('s9'));
  presence.clear(wsA);
  t.ok('presence: 接続を閉じたら両方の窓口が消える', presence.entries().length === 0);

  // ── notifier ──
  const keys = { dPhone: generateNotifyKey(), dTablet: generateNotifyKey() };
  const targets = [
    { id: 'dPhone', platform: 'android', key: keys.dPhone, settings: { ...DEFAULT_DEVICE_SETTINGS, enabled: true }, muted: false },
    { id: 'dTablet', platform: 'android', key: keys.dTablet, settings: { ...DEFAULT_DEVICE_SETTINGS, enabled: true, done: false }, muted: false },
  ];
  const sent = [];
  const sentAt = [];
  const logs = [];
  let nowMs = 2_000_000;
  const pres = createPresence({ now: () => nowMs });
  let online = true;
  const notifier = createPushNotifier({
    devices: () => targets, presence: pres, now: () => nowMs,
    send: (id, b, ttl) => { if (!online) return false; sent.push({ id, ttl, notice: openNotice(keys[id], { hostId: HOST, deviceId: id }, b) }); return true; },
    host: () => ({ hostId: HOST, hostName: 'main-pc' }),
    onSent: (id, at) => sentAt.push([id, at]),
    log: line => logs.push(line),
  });
  const reset = () => { sent.length = 0; sentAt.length = 0; };

  notifier.approval({ id: 'p1', sessionId: 's1', kind: 'tool', title: 'マイグレーション' });
  t.ok('承認: 通知を受ける全端末へ、種類 approval・会話名・id を暗号化して送る',
    sent.length === 2 && sent.every(s => s.notice?.kind === 'approval' && s.notice.title === 'マイグレーション' && s.notice.id === 'p1' && s.notice.session === 's1' && s.notice.host === 'main-pc' && s.notice.hostId === HOST)
    && sent[0].ttl === ttlFor('approval') && sentAt.length === 2);
  t.ok('通し番号は単調に増える', sent[1].notice.seq > sent[0].notice.seq);
  reset();
  notifier.approval({ id: 'p2', sessionId: 's1', kind: 'question', title: '' });
  t.ok('質問は question で送る', sent.length === 2 && sent[0].notice.kind === 'question');
  reset();
  notifier.approvalResolved({ id: 'p1', sessionId: 's1' });
  t.ok('承認が決着したら、送った端末へ取り消し（approval・id 付き）を送る', sent.length === 2 && sent.every(s => s.notice.kind === 'cancel' && s.notice.cancel === 'approval' && s.notice.id === 'p1'));
  reset();
  notifier.approvalResolved({ id: 'p1', sessionId: 's1' });
  t.ok('同じ承認の取り消しは二度送らない', sent.length === 0);
  notifier.approvalResolved({ id: 'never', sessionId: 's9' });
  t.ok('通知していない承認の取り消しは送らない', sent.length === 0);
  notifier.approvalResolved({ id: 'p2', sessionId: 's1' });
  reset();

  nowMs += 100;
  notifier.finished({ sessionId: 's2', outcome: 'ok', completedAt: nowMs - 1000, startedAt: nowMs - 120_000, title: '完了した会話' });
  t.ok('完了: done を設定が入の端末にだけ送る（tablet は done を切っている）', sent.length === 1 && sent[0].id === 'dPhone' && sent[0].notice.kind === 'done' && sent[0].notice.title === '完了した会話' && sent[0].ttl === ttlFor('done'));
  reset();
  notifier.finished({ sessionId: 'channel:c_dev:p_thread', target: 'channel:c_dev:p_thread:p_post', collapse: 'channel:c_dev:p_thread',
    outcome: 'ok', completedAt: nowMs - 1000, startedAt: nowMs - 120_000, title: 'スレッドの題', excerpt: '調べた結果です', actor: 'Owl' });
  t.ok('bot の返信の完了は、開く投稿を session・置き換えるスレッドを collapse・書き出しと bot 名を載せて送る',
    sent.length === 1 && sent[0].notice.session === 'channel:c_dev:p_thread:p_post' && sent[0].notice.collapse === 'channel:c_dev:p_thread'
    && sent[0].notice.excerpt === '調べた結果です' && sent[0].notice.actor === 'Owl');
  reset();
  notifier.viewed('channel:c_dev:p_thread');
  t.ok('スレッドを見たら、投稿を指す通知にスレッドの collapse を付けて消す（端末が同じスレッドの行を見つけられる）',
    sent.length === 1 && sent[0].notice.cancel === 'seen' && sent[0].notice.session === 'channel:c_dev:p_thread:p_post' && sent[0].notice.collapse === 'channel:c_dev:p_thread');
  reset();
  notifier.finished({ sessionId: 's3', outcome: 'ok', completedAt: nowMs - 1000, startedAt: nowMs - 5_000, title: '短い' });
  t.ok('完了: 30 秒未満のターンは送らない', sent.length === 0);
  notifier.finished({ sessionId: 's3', outcome: 'ok', completedAt: nowMs - STALE_DONE_MS - 5000, startedAt: nowMs - 600_000, title: '古い' });
  t.ok('完了: 2 分より古いものは送らない', sent.length === 0);
  notifier.finished({ sessionId: 's3', outcome: 'aborted', completedAt: nowMs, startedAt: nowMs - 600_000, title: '中断' });
  t.ok('中断は送らない（ok と error だけ）', sent.length === 0);
  notifier.finished({ sessionId: 's4', outcome: 'error', completedAt: nowMs, startedAt: nowMs - 2000, title: '失敗した' });
  t.ok('失敗: 短いターンでも failed を送る（tablet にも。failed は入）', sent.length === 2 && sent.every(s => s.notice.kind === 'failed' && s.notice.title === '失敗した'));
  reset();
  notifier.scheduleMissed({ sessionId: 's9', title: '送れなかった会話' });
  t.ok('送信予定を過ぎたらスマホに確認を知らせる', sent.length === 2 && sent.every(s => s.notice.kind === 'scheduleMissed'));
  reset();
  notifier.viewed('s2');
  t.ok('完了を見たら、出ている完了の通知を消す（seen）', sent.length === 1 && sent[0].id === 'dPhone' && sent[0].notice.cancel === 'seen' && sent[0].notice.session === 's2');
  reset();
  notifier.viewed('s2');
  t.ok('見た印の二重送信はしない', sent.length === 0);
  notifier.viewed('s4');
  t.ok('失敗の通知も、見たら消す', sent.length === 2 && sent.every(s => s.notice.cancel === 'seen'));
  reset();

  // 見ている会話は送らない
  pres.set({}, { deviceId: null, visible: true, sessionId: 's5' });
  notifier.approval({ id: 'p5', sessionId: 's5', kind: 'tool', title: 'PC で見ている' });
  t.ok('PC がその会話を見ていれば承認も送らない', sent.length === 0);
  notifier.finished({ sessionId: 's5', outcome: 'ok', completedAt: nowMs, startedAt: nowMs - 100_000, title: '見ている' });
  t.ok('見ている会話の完了も送らない', sent.length === 0);
  t.ok('送った・送らなかった（理由: 30 秒未満・古すぎる・見ている間など）を端末ごとに 1 行ずつ残す。題は書かない',
    ['push done: sent device dPhone session s2', 'push done: skipped (kind-off) device dTablet session s2',
      'push done: skipped (short) device dPhone session s3', 'push done: skipped (stale) device dPhone session s3',
      'push done: skipped (viewing) device dPhone session s5'].every(line => logs.includes(line))
    && !logs.some(line => ['完了した会話', '短い', '古い', '見ている'].some(title => line.includes(title))), logs);

  // 設定の変更・ホスト側の停止
  targets[0].muted = true;
  notifier.approval({ id: 'p6', sessionId: 's6', kind: 'tool', title: 'x' });
  t.ok('ホスト側で止めた端末には送らず、ほかには送る', sent.length === 1 && sent[0].id === 'dTablet');
  targets[0].muted = false;
  reset();
  online = false;
  notifier.approval({ id: 'p7', sessionId: 's7', kind: 'tool', title: 'x' });
  t.ok('送れなかったら最後に送った時刻は進めない', sent.length === 0 && sentAt.length === 0);
  online = true;
  t.ok('ホストの identity が無い間は送らない', (() => {
    const quiet = createPushNotifier({ devices: () => targets, presence: pres, send: () => { throw new Error('should not send'); }, host: () => null });
    return quiet.approval({ id: 'z', sessionId: 'zz', kind: 'tool', title: '' }).length === 0;
  })());

  // 端末の追加の申し込み: 会話に結び付かない「返事が要るとき」。PC が会話を見ていても送り、決着したら消す
  reset();
  notifier.deviceRequest({ id: 'r1', name: 'Galaxy Tab' });
  t.ok('端末の追加の申し込み: 種類 device・端末の名前・申し込みの id を送る', sent.length === 2
    && sent.every(s => s.notice?.kind === 'device' && s.notice.title === 'Galaxy Tab' && s.notice.id === 'r1' && s.notice.session === '') && sent[0].ttl === ttlFor('device'), sent);
  reset();
  notifier.deviceResolved({ id: 'r1' });
  t.ok('申し込みが決着したら取り消し（device・id 付き）を送る', sent.length === 2 && sent.every(s => s.notice?.kind === 'cancel' && s.notice.cancel === 'device' && s.notice.id === 'r1'), sent);
  reset();
  notifier.deviceResolved({ id: 'r1' });
  t.ok('同じ申し込みの取り消しは二度送らない', sent.length === 0);
  targets[1].settings = { ...targets[1].settings, reply: false };
  notifier.deviceRequest({ id: 'r2', name: 'x' });
  t.ok('「返事が要るとき」を切った端末には送らない', sent.length === 1 && sent[0].id === 'dPhone');
  targets[1].settings = { ...targets[1].settings, reply: true };
  reset();

  // ── 完了と失敗の保留（画面が居なくても、落ち着いたら 1 回） ──
  const readyCalls = [], screen = [];
  const busy = { v: false, connected: true };
  const notices = createCompletionNotices({
    busy: () => busy.v,
    send: ev => { if (!busy.connected) return false; screen.push(ev); return true; },
    ready: info => readyCalls.push(info),
  });
  notices.finished('a', 'ok', 10, { startedAt: 1 });
  t.ok('完了: 落ち着いていれば画面と離れた端末の両方へ 1 回', screen.length === 1 && screen[0].outcome === 'ok' && readyCalls.length === 1 && readyCalls[0].startedAt === 1 && readyCalls[0].outcome === 'ok');
  notices.finished('b', 'error', 20, { startedAt: 5 });
  t.ok('失敗も同じく知らせる（outcome: error）', screen.length === 2 && screen[1].outcome === 'error' && readyCalls[1].outcome === 'error');
  notices.finished('c', 'aborted', 30);
  t.ok('中断は知らせない', screen.length === 2 && readyCalls.length === 2);
  busy.v = true;
  notices.finished('d', 'ok', 40);
  t.ok('子が動いている間は保留（離れた端末にも出さない）', screen.length === 2 && readyCalls.length === 2);
  busy.v = false; busy.connected = false;
  notices.changed('d');
  t.ok('画面が居なくても、落ち着いた時点で離れた端末へ 1 回（画面の分は保留のまま）', readyCalls.length === 3 && readyCalls[2].sessionId === 'd' && screen.length === 2);
  notices.changed('d'); notices.changed();
  t.ok('離れた端末への通知は二重にならない', readyCalls.length === 3);
  busy.connected = true;
  notices.changed();
  t.ok('画面がつながったら、保留していた分が 1 回届く', screen.length === 3 && screen[2].sessionId === 'd' && readyCalls.length === 3);
  const throwing = createCompletionNotices({ busy: () => false, send: () => true, ready: () => { throw new Error('boom'); } });
  let thrown = false;
  try { throwing.finished('x', 'ok', 1); } catch { thrown = true; }
  t.ok('離れた端末への通知が投げても、画面への通知は止まらない', !thrown);

  // ── この PC の設定の保存（設定の notifyEvents。前の版の notify.json は移行が済むまで読むだけ） ──
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-notify-settings-'));
  try {
    const ALL_ON = JSON.stringify({ done: true, reply: true, failed: true });
    let stored = { migrations: ['settings-scopes'] };
    const saves = [];
    const deps = { dataDir: dir, prefs: async () => stored, save: async (key, value) => { saves.push(key); stored = { ...stored, [key]: value }; return stored; } };
    const s = createNotifySettings(deps);
    t.ok('PC の設定の既定は 3 つとも入', JSON.stringify(await s.pc()) === ALL_ON);
    await Promise.all([s.set({ failed: false }), s.set({ done: false, junk: 1 })]);
    const again = createNotifySettings(deps);
    t.ok('PC の設定は書いた項目だけ置き換わり（続けて書いても前の分を落とさない）、設定の notifyEvents に保存されて読み直せる',
      JSON.stringify(await again.pc()) === JSON.stringify({ done: false, reply: true, failed: false })
      && JSON.stringify(stored.notifyEvents) === JSON.stringify({ done: false, reply: true, failed: false }) && saves.every((k) => k === 'notifyEvents'));
    const files = await fs.readdir(dir);
    t.ok('notify.json は書かない（前の版へ戻したときのために残すだけ）', !files.includes('notify.json'), files.join());

    // 移行が済む前（失敗して次の起動でやり直す間）は、前の版の notify.json を読む。壊れていれば既定
    await fs.writeFile(path.join(dir, 'notify.json'), JSON.stringify({ pc: { done: false, reply: true, failed: true } }));
    const legacy = createNotifySettings({ dataDir: dir, prefs: async () => ({}), save: async () => ({}) });
    t.ok('移行の前は notify.json の pc を読む', JSON.stringify(await legacy.pc()) === JSON.stringify({ done: false, reply: true, failed: true }));
    t.ok('移行の後は notify.json を読まない（設定に無ければ既定）', JSON.stringify(await createNotifySettings({ ...deps, prefs: async () => ({ migrations: ['settings-scopes'] }) }).pc()) === ALL_ON);
    await fs.writeFile(path.join(dir, 'notify.json'), '{ broken');
    t.ok('壊れたファイルは既定に戻る', JSON.stringify(await createNotifySettings({ dataDir: dir, prefs: async () => ({}), save: async () => ({}) }).pc()) === ALL_ON);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
  const pending = fixtures.responses['call.pending'];
  const [ring] = pending.rings;
  const { ringId, callId, expiresAt } = ring;
  const delivery = { recipientUid: 'alice', workspaceId: 'w', signal: 'ring', payload: ring };
  const fake = createCallFakes({ deliver: notifier.deliver });
  targets[0].pairedUid = 'alice';
  targets[1].pairedUid = null;
  nowMs = expiresAt - 500;
  sent.length = 0;
  fake.deliver(delivery);
  const call = sent[0]?.notice;
  t.ok('着信を本人の端末だけに暗号化し、部屋の識別子や宛先は含めず残り時間だけ届ける',
    sent.length === 1 && sent[0].id === 'dPhone' && sent[0].ttl === 500 && call?.kind === 'callRing'
    && call.ringId === ringId && call.callId === callId && call.fromName === ring.from.name && call.expiresAt === expiresAt
    && call.label === ring.label && !('room' in call || 'recipientUid' in call));
  sent.length = 0;
  const longName = '界'.repeat(120);
  fake.deliver({ ...delivery, payload: { ...ring, from: { ...ring.from, name: longName }, label: longName } });
  const shortened = sent[0]?.notice;
  t.ok('発信者名と会話名がともに長くても固定長に収め、両方を残す',
    shortened?.ringId === ringId && shortened.fromName.length > 0 && shortened.label.length > 0
    && shortened.fromName.length + shortened.label.length < longName.length * 2);
  for (const owner of [null, 'owner']) {
    const ownerUid = () => owner;
    targets[0].pairedUid = notifyPairedUid({ via: 'plus', plusUid: 'alice' }, ownerUid);
    targets[1].pairedUid = notifyPairedUid({ via: 'own' }, ownerUid);
    sent.length = 0;
    fake.deliver({ ...delivery, recipientUid: owner, payload: { ...ring, label: '' } });
    t.ok(`Plus ${owner ? 'ログイン中' : '未ログイン'}の所有者に自前の中継で着信し、空の会話名を保つ`,
      sent.length === 1 && sent[0].id === 'dTablet' && sent[0].notice.label === '');
  }
  sent.length = 0;
  fake.deliver({ ...delivery, recipientUid: 'bob' });
  targets[1].pairedUid = undefined;
  fake.deliver({ ...delivery, recipientUid: null });
  nowMs = expiresAt;
  fake.deliver(delivery);
  t.ok('他人宛てと期限切れを所有者にも送らない', sent.length === 0);
  fake.deliver({ ...delivery, signal: 'ringClosed', payload: { ringId, callId, result: 'accepted' } });
  t.ok('終了は本人だけに届け、理由を送らない', sent.length === 1 && sent[0].id === 'dPhone'
    && sent[0].notice?.kind === 'callClose' && sent[0].notice.ringId === ringId && !('result' in sent[0].notice));

  let tap = {};
  let receive;
  let reply = pending;
  const host = {
    plyRemote: { hostId: HOST, notify: { takeCall: async () => tap } },
    addEventListener(_, fn) { receive = fn; }, removeEventListener() {},
  };
  const requests = [];
  const unbind = bindAndroidCalls({ host, dispatch: fake.dispatch, onError: err => { throw err; },
    hostConnection: id => ({ request(op, args) { requests.push([id, op, args.version]); return reply; } }) });
  tap = { hostId: 'other', ringId, action: 'accept' };
  await receive();
  t.ok('受信と別ホストの操作は応答にならない', !requests.length && !fake.calls.length);
  tap = { hostId: HOST, ringId, action: 'accept' };
  await receive();
  tap.action = 'decline';
  await receive();
  reply = { ...pending, rings: [] };
  await receive();
  reply = { ...pending, serverNow: expiresAt };
  await receive();
  unbind();
  t.ok('毎回本人の未応答一覧を確認し、終了済み・期限切れには応答しない', requests.length === 4
    && requests.every(([id, op, version]) => id === HOST && op === 'call.pending' && version === CALL_VERSION)
    && fake.calls.map(c => c.args.action).join() === 'accept,decline');
}
