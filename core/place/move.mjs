// 個人のデータの保存先を替える（移行・追加・まとめる・写しから戻す・やめる）と、人が替わった時に誰のデータを開くか。
// ホストごとに 1 つ。操作は core/ops/place.mjs、物の写しは copy.mjs、ページは pages.mjs、覚えるファイルは ledger.mjs。
//
// 移行の順番:
//   1 行き先を読む（つながらない・古いなら、元に触らずに終わる）  2 元に印を書く（以後、元は変えられない。先に書いた 1 つだけが通る）
//   3 全部を写す  4 読み戻して件数と中身を比べる  5 元の印に移り先を書く  6 つなぎ先を替える
// 決まるのは 5 の 1 回の書き込みだけ。その前に止まれば、元の印と行き先に書いた物を外して元のまま。後に止まれば、続きから 6 をする。
// 5 は 2 で書いた印の番号を見て書くので、途中でほかのホストが「移行をやめる」をしていれば通らない。
// 途中の記録は、書く前にファイルへ残す。起動した時とつながった時に catchUp で片付ける。
//
// 元の印に書く移り先: 'plus:<uid>'・'server:<id>'・'pc…@<hostId>'（PC の中の名前は、ほかのホストでは意味が無いのでホストを付ける）。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CLOSED, ItemError, itemBytes, LIMITS } from '../../relay/items/contract.mjs';
import { RENAME_LOG } from '../../relay/items/headings.mjs';
import { NONE, PC, scopeOf, viewer } from './index.mjs';
import { withOwner } from './kinds/channel.mjs';
import { chatPlace, firstOwnerOf, moveChats, openLedger, openOf, OUTSIDE, ownFirst, person, showsOutside } from './ledger.mjs';
import { checkItems, closedOf, copyItems, eraseItems, mirrorAll, putClosed, readAll, readClosed, removeItems } from './copy.mjs';
import { bundleHash, importedId, rootIdsOf } from './pages.mjs';
import { createTeamPlaces } from './team.mjs';

const COUNTED = ['channel', 'bot', 'routine', 'memory', CLOSED];
const NOTHING = Object.freeze({ sessions: 0, channels: 0, bots: 0, pages: 0 });
const RETRY_MS = 10_000;
/** 待てばつながるかもしれない断り。通信の失敗には、決まった code が無い */
const UNREACHABLE = ['OFFLINE', 'UNAVAILABLE','UNAUTHORIZED', 'LIMIT', 'FAILED'];
const failureOf = error => (['FULL', 'TOO_LARGE'].includes(error?.code) ? 'full'
  : typeof error?.code !== 'string' || UNREACHABLE.includes(error.code) || /^E[A-Z]+$/.test(error.code) ? 'unreachable' : 'other');
/** 聞かない移行で、待っても変わらない断り。ほかの失敗は試し直す */
const FINAL = ['UNAUTHORIZED', 'FORBIDDEN', 'FULL', 'TOO_LARGE', 'INVALID'];
/** 1 回で送れる大きさを超える量は、Plus にも自分のサーバーにも入らない。送ると途中で切れて「つながらない」に見えるので、書く前に断る */
function fitsOneWrite(items) {
  let bytes = 0;
  for (const item of items.values()) bytes += itemBytes(JSON.stringify(item));
  return bytes <= LIMITS.writeBytes;
}

const isPc = hold => hold.startsWith('pc');
const kindOf = hold => (isPc(hold) ? 'this-pc' : hold.slice(0, hold.indexOf(':')));
const isEmpty = contents => Object.values(contents).every(count => count === 0);
/** 会話とページのほかの中身の件数。of は、種類の物の data の一覧 */
const countItems = of => ({ channels: of('channel').filter(c => c.kind === 'channel' && !c.home).length, bots: of('bot').length, memories: of('memory').length });
const add = (list, ...values) => { for (const value of values) if (!list.includes(value)) list.push(value); };
const hasHeading = items => items.some(({ id }) => id !== RENAME_LOG);

/** ほかの端末が先に始めた移行 */
class Busy extends Error {
  constructor(closed) { super('another move is running'); this.closed = closed; }
}

/** 新しい移行の分から順に、移った元の id を今の保存先 at の id へ。何度も移した分は、行き先が次の移る元につながる順にたどる */
function movedIds(moves, at, id) {
  const found = [];
  for (let start = moves.length - 1; start >= 0; start--) {
    let { dest, requestId } = moves[start], next = importedId(requestId, id);
    for (const move of moves.slice(start + 1)) {
      if (move.source === dest) { next = importedId(move.requestId, next); dest = move.dest; }
    }
    if (dest === at) found.push(next);
  }
  return found;
}

/**
 * @param {object} o
 * @param {string} o.dataDir
 * @param {() => string} o.hostId 今のこのホストの id（this-host.mjs）
 * @param {(id: string) => boolean} [o.isThisHost]
 * @param {Awaited<ReturnType<import('./index.mjs').openPlaces>>} o.places
 * @param {(file: string) => import('../../relay/items/contract.mjs').Place & { close: () => void }} o.openStore この PC のファイル 1 つを開く
 * @param {(hold: string) => import('./pages.mjs').Pages|null} o.pagesOf その保存先のページ。つながらなければ null
 * @param {(hold: string, owns: Function, channels: object[]) => Promise<{ sessions: number, cloud: number, otherHosts: number, roots?: Map }>} o.countRows その保存先の、個人の一覧の行の数。つながらなければ、最後に読めた数
 * @param {() => { uid: string, plan: 'unknown'|'none'|'active'|'grace'|'ended' }|null} o.plus ログイン中のアカウントと、個人の契約
 * @param {() => { id: string, name: string }|null} o.server つながっている自分のサーバー
 * @param {(id: string) => Promise<boolean>} o.usesServer そのサーバーを使う設定か。つながっていなくても答える
 * @param {() => { workspaceId: string, shared: boolean, role: string|null }[]|null} o.teams このホストが今入っている組織と、持ち主の役割。まだ分からなければ null
 * @param {(uid: string) => boolean} o.noticed Plus へ保存するお知らせを、もう見せたか
 * @param {(hostId: string) => string} o.hostName
 * @param {(moved: { channels: Record<string, string>, pages: Record<string, string> }) => Promise<void>} o.onMoved
 *   id が替わった物（元 → 今）。このホストのスレッドを付け替える。落ちた時は同じ物でもう一度呼ぶ
 * @param {(hold: string) => Promise<void>} o.dropPages この PC の 1 組のページを消す
 * @param {() => void} o.onChange 状態が変わった
 * @param {(error: unknown) => void} o.onError 続けられる失敗。文に中身は入らない
 * @param {boolean} [o.adopts] この PC の物を、聞かずに Plus へ足すホスト（個人のクラウド）。adopt で始める
 */
export function createDataPlace({ dataDir, hostId, isThisHost = id => id === hostId(), places, openStore, pagesOf, countRows, plus, server, usesServer, teams, noticed, hostName, onMoved, dropPages, onChange, onError, adopts = false, now = Date.now }) {
  const ledger = openLedger(dataDir);
  const team = createTeamPlaces({ places, ledger, hostId, teams, noticed, onMoved, onError, now });
  const stores = new Map();
  let shown = null;       // 画面に出す移行
  let request = null;     // ［もう一度］でやり直す頼み
  let running = false;
  let adopting = false;   // 聞かない移行を、この起動でまだ終えていない
  let closing = false;
  let timer = null;
  let tail = Promise.resolve();
  let version = 0;
  function changed() {
    version++;
    onChange();
  }

  /** 保存先を替える操作を 1 つずつにする */
  function inTurn(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  }

  // ── この PC のファイル ────────────────────────────────────────────

  const fileOf = hold => path.join(dataDir, `place-${hold.slice('pc:'.length)}.db`);
  function openPc(hold) {
    const store = openStore(fileOf(hold));
    stores.set(hold, store);
    places.provide(hold, store);
  }
  async function dropPc(hold) {
    places.provide(hold, null);
    stores.get(hold)?.close();
    stores.delete(hold);
    for (const end of ['', '-wal', '-shm']) fs.rmSync(fileOf(hold) + end, { force: true });
    await dropPages(hold);
  }
  for (const hold of Object.keys(ledger.state.holds)) if (isPc(hold) && hold !== PC) openPc(hold);

  function side(hold) {
    const place = places.placeOf(hold);
    if (!place) throw new ItemError('OFFLINE');
    return { place, scope: scopeOf(null), viewer };
  }

  // ── 誰のデータか（決まり 7・8）────────────────────────────────────────

  const userOf = state => state.user ?? '';
  const me = (state = ledger.state) => state.people[userOf(state)] ?? person();
  /** まとめる先。まだ調べていない間は、無いのと同じ */
  const splitOf = ({ split }) => (split === 'check' ? null : split);
  const here = () => openOf(me());
  const plusHold = () => { const account = plus(); return account ? `plus:${account.uid}` : null; };
  const serverHold = () => { const to = server(); return to ? `server:${to.id}` : null; };
  const ready = () => plus()?.plan === 'active';

  /** 今の人に見せてよいか。ほかの人の物は、あることも見せない */
  function isMine(hold, state = ledger.state) {
    if (hold === openOf(me(state))) return true;
    if (hold.startsWith('plus:')) return hold === `plus:${state.user}`;
    const owner = state.holds[hold]?.owner;
    return owner === null || (owner !== undefined && owner === state.user);
  }

  /** ログアウト中なら、PC の物のまま */
  const claim = (state, hold, uid) => { if (uid && state.holds[hold]?.owner === null) state.holds[hold].owner = uid; };

  function newPc(state) {
    const hold = `pc:${randomUUID().slice(0, 8)}`;
    state.holds[hold] = { owner: state.user };
    return hold;
  }

  // ── 中身の件数 ─────────────────────────────────────────────────

  const pageCounts = new Map();
  async function countPages(hold) {
    const pages = await pagesOf(hold)?.count();
    if (pages === undefined) throw new ItemError('OFFLINE');
    pageCounts.set(hold, pages);
    return pages;
  }
  function ownsChats(origin, hold = here()) {
    const { user, holds } = ledger.state;
    if (origin === OUTSIDE) return Boolean(hold) && hold === here() && showsOutside(ledger.state, user);
    const owner = holds[hold]?.owner;
    return Boolean(hold) && (!user || !owner || owner === user) && chatPlace(ledger.state, origin) === hold;
  }
  async function count(hold, items, pages, owns = origin => ownsChats(origin, hold)) {
    const of = kind => items.filter(item => item.kind === kind).map(({ id, data }) => ({ id, ...data }));
    const { channels, memories } = countItems(of);
    const rows = await countRows(hold, owns, of('channel')), bots = of('bot'), routines = of('routine').filter(({ paused }) => !paused);
    return {
      contents: { sessions: rows.sessions, channels, bots: bots.length, pages, memories },
      activeBots: bots.filter(bot => bot.pulse.on !== false || routines.some(({ botId }) => botId === bot.id)).length,
      cloudSessions: rows.cloud, otherHostSessions: rows.otherHosts,
    };
  }
  async function look(hold, owns) {
    const all = await readAll(side(hold), COUNTED);
    return { closed: closedOf(all), ...await count(hold, [...all.items.values()], await countPages(hold), owns) };
  }
  /** 今の保存先。つながらない間は、写しと、最後に数えたページの数 */
  async function lookHere(hold) {
    const mirror = places.of(null);
    return count(hold, COUNTED.flatMap(kind => mirror.list(kind).map(item => ({ kind, ...item }))), await countPages(hold).catch(() => pageCounts.get(hold) ?? 0));
  }

  /** Pleiad の外で始めた会話はどの保存先にも出るので、最初の組にだけ数える */
  const isLive = async (hold, counts = () => true) => {
    const { closed, contents } = await look(hold, origin => (origin === OUTSIDE ? hold === PC : counts(origin)) && ownsChats(origin, hold));
    return !closed?.data.to && !isEmpty(contents);
  };
  /** 前の保存先から付いてきたチャットのほかに、中身があるか。無ければ、聞かずに次の保存先を開いてよい（チャットは一緒に付いていく） */
  const isUsed = hold => isLive(hold, (origin = PC) => origin === hold);
  /** 今は開いていない、この PC の中のデータ。移行済みの控えと空の物は除く */
  async function livePcs() {
    const found = [];
    for (const hold of Object.keys(ledger.state.holds)) if (isPc(hold) && hold !== here() && isMine(hold) && await isLive(hold)) found.push(hold);
    return found;
  }

  const placeOf = hold => ({ kind: kindOf(hold), name: hold === serverHold() ? server().name : '' });

  /** つなぎ直したサーバーが空で、この PC に写しがあるか（どちらでもなければ null） */
  async function restorable() {
    const at = here(), to = serverHold();
    if (!at?.startsWith('server:') || !to || to === at || places.of(null).online || me().answered.includes(`restore:${to}`)) return null;
    const { contents } = await lookHere(at);
    return isEmpty(contents) || !isEmpty((await look(to)).contents) ? null : { ...contents, pages: 0 };
  }

  const isAnswered = (one, hold) => one.answered.includes(kindOf(hold)) || one.answered.includes(hold);
  /** 今、聞くこと */
  function askOf(one, at, contents) {
    const split = splitOf(one), { answered } = one;
    if (split) return answered.includes(split) ? null : split;
    if (isEmpty(contents)) return null;
    if (ready() && kindOf(at) !== 'plus' && !answered.includes('plus')) return 'plus';
    return isPc(at) && serverHold() && isMine(serverHold()) && !isAnswered(one, serverHold()) ? 'server' : null;
  }

  // ── 状態 ──────────────────────────────────────────────────────

  async function leftOf(state, unavailable = new Map()) {
    const at = here(), found = [], seen = {};
    const holds = new Set([...Object.keys(state.holds), ...(plusHold() ? [plusHold()] : [])]);
    for (const hold of holds) {
      if (hold === at || !isMine(hold)) continue;
      let known = me().seen[hold] ?? null, online = true;
      try {
        const { closed, contents, activeBots } = await look(hold);
        known = closed?.data.to || isEmpty(contents) ? null : { contents, stoppedBots: isPc(hold) ? activeBots : 0 };
      } catch (error) {
        unavailable.set(hold, error?.code);
        if (isPc(hold)) onError(error);
        online = false;
      }
      if (!known) continue;
      if (!isPc(hold)) seen[hold] = known;
      found.push({ id: hold, ...placeOf(hold), online, ...known });
    }
    if (JSON.stringify(seen) !== JSON.stringify(me().seen) && state.people[userOf(state)]) ledger.update(next => { me(next).seen = seen; });
    return found;
  }

  async function previousOf({ previous }) {
    if (!previous) return null;
    try {
      const { closed, contents } = await look(previous.hold);
      return closed?.data.to ? { ...placeOf(previous.hold), contents, whole: previous.whole } : null;
    } catch { return { ...placeOf(previous.hold), contents: NOTHING, whole: previous.whole }; }
  }

  const currentOf = at => ({ id: at, ...placeOf(at), link: places.targetOf(null) === at && places.of(null).online ? 'ok' : 'down' });

  /** ほかの端末が進めている移行 */
  function moveOf({ by, kind, toward, serverName }) {
    const startedOn = hostName(by);
    const to = toward === 'this-pc' ? { kind: 'pc', name: startedOn }
      : { kind: toward ?? 'plus', name: toward === 'server' && typeof serverName === 'string' ? serverName.trim() : '' };
    return { kind: kind ?? 'move', from: placeOf(here()), to, status: 'running', startedOn };
  }

  /** 読む間に保存先が替わったら、前と後が混ざらないように読み直す */
  async function status() {
    for (;;) {
      const from = version, found = await readStatus();
      if (from === version) return found;
    }
  }
  async function readStatus() {
    const state = ledger.state, one = me(), at = openOf(one);
    // まだ選んでいない = ログインの画面。前の人のデータがあることは出さない
    if (!at) {
      return { current: { id: null, kind: 'plus', name: '', link: 'ok', contents: NOTHING, activeBots: 0, cloudSessions: 0, otherHostSessions: 0 },
        left: [], split: null, ask: null, restore: null, move: null, previous: null, teams: team.status() };
    }
    const settled = places.targetOf(null) === at;
    const { contents, ...rest } = settled ? await lookHere(at) : { contents: NOTHING, activeBots: 0, cloudSessions: 0, otherHostSessions: 0 };
    const closed = settled ? places.of(null).get(CLOSED, CLOSED)?.data : null;
    const unavailable = new Map(), left = await leftOf(state, unavailable), serverId = serverHold();
    const ask = askOf(one, at, contents);
    const unreadable = [];
    if (ready() && unavailable.has(plusHold())) unreadable.push('plus');
    if (serverId && unavailable.has(serverId) && unavailable.get(serverId) !== 'NO_STORAGE') unreadable.push('server');
    const checkServer = one.split === 'check' && isPc(at) && !!serverId && isMine(serverId) && (!plus() || plus().plan === 'none');
    return {
      serverId, checkServer, outdated: unavailable.get(serverId) === 'NO_STORAGE',
      current: { ...currentOf(at), contents, ...rest },
      left, unreadable, split: splitOf(one), ask: unreadable.includes(ask) ? null : ask, restore: await restorable().catch(() => null),
      move: shown ?? (closed?.to === null && !isThisHost(closed.by) ? moveOf(closed) : null),
      previous: await previousOf(one), teams: team.status(),
    };
  }

  /** 今の人のデータを開く */
  async function open() {
    const at = here() ?? NONE;
    if (isPc(at) && at !== PC && !stores.has(at)) openPc(at);
    if (places.targetOf(null) !== at) await places.switchTo(null, at);
  }
  /** 覚えた値を替えてから開く。つながらなければ、つながった時に開く。opened は、開いた後・知らせる前にする事 */
  async function change(update, opened = null) {
    ledger.update(update);
    try { await open(); } catch (error) { onError(error); retryLater(); }
    await opened?.();
    changed();
  }

  // ── 移行 ──────────────────────────────────────────────────────

  const saveMove = part => ledger.update(state => { Object.assign(state.move, part); });

  async function copyPages(move, replace) {
    const from = pagesOf(move.source), to = pagesOf(move.dest);
    if (!from || !to) throw new ItemError('OFFLINE');
    const bundle = await from.export(), requestId = randomUUID();
    // requestId は、前のリンクをたどるために残す（ページの新しい id は importedId(requestId, 元の id)。0 件なら残さない）
    const pages = { old: replace ? await to.roots() : [], wrote: rootIdsOf(bundle.pages).map(id => importedId(requestId, id)), ids: {},
      ...(bundle.pages.length && { requestId }) };
    saveMove({ pages });
    if (bundle.pages.length) saveMove({ pages: { ...pages, ids: await to.import(bundle, requestId) } });
    return async () => { if (bundleHash(await from.export()) !== bundleHash(bundle)) throw new ItemError('CONFLICT', 'pages'); };
  }

  /**
   * 1 か所を、行き先へ移す。addOnly は聞かない移行で、足すだけ。
   * @returns {Promise<boolean>} addOnly で行き先が閉じていれば、何も書かずに false
   */
  async function transfer(source, dest, kind, addOnly = false) {
    const fresh = !ledger.state.holds[dest] && isPc(dest);
    if (fresh) openPc(dest);
    const from = side(source), to = side(dest), there = await look(dest);
    if (there.closed?.data.to === null) throw new Busy(there.closed.data);
    // ほかの保存先へ移したのは人の選択なので、開き直して置き換えない
    if (addOnly && there.closed) return false;
    // 前の回の残りを外せないまま足すと、後の片付けが今の分まで消す
    if (addOnly && ledger.state.leftovers.some(leftover => leftover.dest === dest)) throw new ItemError('CONFLICT');
    const token = randomUUID(), replace = Boolean(there.closed);
    ledger.update((state) => {
      if (fresh) state.holds[dest] = { owner: state.user };
      state.move = { token, kind, source, dest, person: state.user, fresh, first: source === openOf(me(state)), whole: replace || isEmpty(there.contents),
        wrote: [], retired: there.closed, pages: null, channels: {}, renamed: [], moved: false };
    });
    const mark = { at: now(), by: hostId(), to: null, token, kind, toward: kindOf(dest) };
    // 見ている端末の接続先とは限らない。移行中は行き先の表示名だけを伝える。
    if (mark.toward === 'server') mark.serverName = placeOf(dest).name;
    const rev = await putClosed(from, 0, mark);
    if (rev === null) throw new Busy((await readClosed(from))?.data);
    const all = await readAll(from);
    if (!isPc(dest) && !fitsOneWrite(all.items)) throw new ItemError('FULL');
    if (replace && await putClosed(to, there.closed.rev, null) === null) throw new ItemError('CONFLICT');
    const { wrote, channels, renamed } = await copyItems(all, to, { replace, before: items => saveMove({ wrote: items }) });
    await checkItems(to, wrote);
    const checkSource = await copyPages(ledger.state.move, replace);
    saveMove({ channels, renamed });
    await checkSource();
    // 付いていくほかのホストも、行き先の方に寄せたチャンネルのスレッドを開け、前のリンクをたどれるように、印に添える
    const { requestId } = ledger.state.move.pages;
    const joinedAt = now();
    if (await putClosed(from, rev, { ...mark, at: joinedAt, to: isPc(dest) ? `${dest}@${hostId()}` : dest, channels, ...(requestId && { requestId }) }) === null) throw new ItemError('CONFLICT', 'closed');
    markMoved(joinedAt);
    return true;
  }

  /** 無くしたサーバーの代わりに、手元の写しを新しいサーバーへ入れる。元には触れない */
  async function restore(dest) {
    if (!await restorable()) throw new ItemError('CONFLICT');
    const source = here();
    ledger.update((state) => {
      state.move = { token: null, kind: 'restore', source, dest, person: state.user, fresh: false, first: true, whole: false,
        wrote: [], retired: null, pages: null, channels: {}, renamed: [], moved: false };
    });
    const { wrote, channels, renamed } = await copyItems(mirrorAll(places.of(null)), side(dest), { replace: false, before: items => saveMove({ wrote: items }) });
    await checkItems(side(dest), wrote);
    saveMove({ channels, renamed });
    markMoved();
  }

  /** 前のリンクをたどるための、済んだ移行の記録。済んだ順に足す */
  const notePages = (state, source, dest, requestId) => {
    if (requestId) (state.moves ??= []).push({ source, dest, requestId });
  };

  /** 決まった後。つなぎ先・持ち主・控えを 1 回で替える */
  function markMoved(joinedAt = now()) {
    ledger.update((state) => {
      const { move } = state, one = state.people[move.person ?? ''];
      move.moved = true;
      moveChats(state, move.source, move.dest, joinedAt, move.person);
      notePages(state, move.source, move.dest, move.pages?.requestId);
      claim(state, move.source, move.person);
      claim(state, move.dest, move.person);
      add(one.answered, 'plus', 'server');
      if (move.first) Object.assign(one, { at: move.dest, asking: null });
      if ([kindOf(move.dest), 'check'].includes(one.split)) one.split = null;
      if (move.kind === 'restore') one.previous = null;
      else if (move.first || !one.previous?.whole) one.previous = { hold: move.source, whole: move.whole };
    });
  }

  /** 決まった移行の残り。何度やってもよい */
  async function finish() {
    const { dest, person: uid, pages, channels, renamed } = ledger.state.move;
    if (pages?.old.length) await pagesOf(dest).erase(pages.old);
    if (uid === ledger.state.user) {
      await open();
      await onMoved({ channels, pages: pages?.ids ?? {} });
    }
    ledger.update((state) => { state.move = null; });
    if (shown) shown = { ...shown, renamedBots: [...shown.renamedBots, ...renamed] };
  }

  /** 決まらなかった移行を、始める前に戻す。行き先に残った物は、つながった時に外す */
  async function undo(closed) {
    const { source, dest, token, fresh, wrote, retired, pages } = ledger.state.move;
    if (closed?.data.token === token && token) await putClosed(side(source), closed.rev, null);
    if (fresh) await dropPc(dest);
    ledger.update((state) => {
      state.move = null;
      if (fresh) delete state.holds[dest];
      else if (wrote.length || retired || pages) state.leftovers.push({ dest, wrote, retired, pages: pages?.wrote ?? [] });
    });
  }

  const forget = leftover => ledger.update((state) => { state.leftovers = state.leftovers.filter(item => JSON.stringify(item) !== JSON.stringify(leftover)); });
  async function cleanOne(leftover) {
    const { dest, wrote, retired, pages, erase } = leftover, to = side(dest);
    if (erase) {
      const there = pagesOf(dest);
      if (await eraseItems(to, erase)) await there.erase(await there.roots());
      ledger.update((state) => { for (const one of Object.values(state.people)) if (one.previous?.hold === dest) one.previous = null; });
    } else {
      if (pages.length) await pagesOf(dest).remove(pages);
      if (retired) await retire(to, retired, wrote); else await removeItems(to, wrote);
    }
    forget(leftover);
  }
  /** やめた移行が残した物と、消す途中で落ちた控えを片付ける */
  async function clean() {
    for (const leftover of ledger.state.leftovers) try { await cleanOne(leftover); } catch (error) { onError(error); }
  }
  /** 控えを消す。消せなければ、控えのまま残して投げる。印を戻せていない時だけ、後で clean が続きをする */
  async function erasePrevious(dest, closed) {
    const leftover = { dest, erase: closed };
    ledger.update((state) => { state.leftovers.push(leftover); });
    try { await cleanOne(leftover); } catch (error) {
      if ((await readClosed(side(dest)).catch(() => null))?.data.to) forget(leftover);
      throw error;
    }
  }

  /** 開け直した控えを、控えに戻す。その間にほかの物が入っていれば、今の保存先として使われているので触らない */
  async function retire(to, retired, wrote) {
    const { items } = await readAll(to), ours = new Set(wrote.map(({ kind, id }) => `${kind}\n${id}`));
    if (closedOf({ items }) || [...items].some(([key, { rev }]) => rev > retired.rev && !ours.has(key))) return;
    await putClosed(to, 0, retired.data);
  }

  /** 途中の移行の始末 @returns {Promise<boolean>} 移行が済んだか */
  async function settle() {
    const { move } = ledger.state;
    if (!move) return false;
    if (!move.moved) {
      const closed = move.token && await readClosed(side(move.source));
      if (!closed || closed.data.token !== move.token || closed.data.to === null) {
        await undo(closed);
        return false;
      }
      markMoved(closed.data.at);
    }
    await finish();
    return true;
  }

  /** ほかの端末が移した先を、この PC で開けるか。'later' は、行き先は分かっていて、まだ用意ができていない（起動の途中・ログインの期限切れ・サーバーにつながらない） */
  async function reach(hold) {
    const mine = isMine(hold), kind = kindOf(hold);
    if (mine && places.placeOf(hold)) return 'now';
    // 初めてつないだサーバーは、refresh が持ち主を書くまで誰の物か分からない
    if (!mine && (kind !== 'server' || ledger.state.holds[hold])) return 'never';
    return kind === 'plus' || (kind === 'server' && await usesServer(hold.slice('server:'.length))) ? 'later' : 'never';
  }

  /** ほかの端末が移した先を開く。元の印は、途中で落ちた自分の物なら外す */
  async function follow() {
    const at = here();
    if (!at || !places.placeOf(at)) return;
    const closed = await readClosed(side(at));
    if (!closed) return;
    const { to, by, requestId, channels = {} } = closed.data;
    if (to === null) {
      if (isThisHost(by)) await putClosed(side(at), closed.rev, null);
      return;
    }
    const end = to.lastIndexOf('@');
    const mine = end >= 0 && isThisHost(to.slice(end + 1)) ? to.slice(0, end) : to;
    const when = await reach(mine);
    // 用意ができた時に refresh・catchUp が来る。それまでは何も替えない
    if (when === 'later') return;
    // 開ける物が無い（別の PC・この PC が使っていないサーバー・別の人の Plus）なら、新しい 1 組から始める。この PC のチャットはここに残る（サーバーは、つないだ時に refresh が開く）
    const elsewhere = when === 'never';
    // 移り先をまだ開けなくても付け替える。後で開いた時には、寄せた元が分からない
    await onMoved({ channels, pages: {} });
    await change((state) => {
      const one = me(state), next = elsewhere ? newPc(state) : mine;
      moveChats(state, at, next, closed.data.at);
      // 移り先をまだ開けなくても、後で開いた時に前のリンクをたどれるように残す
      notePages(state, at, mine, requestId);
      Object.assign(one, { at: next, asking: null });
      // 前にサーバーを選んでいても、中身の移った先のサーバーは、つないだ時に開く
      if (elsewhere) one.answered = one.answered.filter(item => item !== 'server');
      add(one.answered, ...(!elsewhere ? ['plus', 'server'] : kindOf(at) === 'plus' ? ['plus'] : [at]));
    });
  }

  /** 台帳を今の人・契約・つなぎ先に合わせる途中で失敗した。同じ人のままでも、やり直しがいる */
  let unfinished = false;
  function retryLater() {
    if (timer || closing) return;
    timer = setTimeout(async () => {
      timer = null;
      // 読み取りや以前の組を閉じる所で失敗した時は、先に人を替える。ログインを読めるまでは誰に替えるか分からず、読めた時に refresh が来る
      const known = plus() !== undefined, isSame = () => !known || ledger.state.user === (plus()?.uid ?? null);
      if (known && (unfinished || !isSame())) await refresh();
      if (isSame()) await catchUp();
    }, RETRY_MS);
    timer.unref?.();
  }

  /** 誰の物か分からない間は、閉じずにそのまま使う */
  async function moveTeams() {
    if (!ledger.state.unread && !await team.catchUp()) retryLater();
  }

  /** 起動した時・つながった時・今の保存先に印が付いた時に呼ぶ。途中の移行を片付け、ほかの端末が移した先に付いていく */
  const catchUp = () => inTurn(async () => {
    try {
      const done = await settle();
      if (shown?.status === 'running' && !running) shown = done ? { ...shown, status: 'done' } : null;
      await clean();
      await follow();
      await open();
    } catch (error) {
      onError(error);
      retryLater();
    }
    await moveTeams();
    changed();
    adoptNow();
  });

  // ── 聞かない移行 ────────────────────────────────────────────────

  /** この PC の組にいれば、Plus へ足し始める。待てば変わる失敗は retryLater から catchUp を通ってここへ戻る */
  function adoptNow() {
    if (!adopting || running || closing || ledger.state.move) return;
    if (!here()?.startsWith(PC)) { adopting = false; return; }
    request = { kind: 'move', from: 'current', to: 'plus', addOnly: true };
    begin();
  }

  // ── 頼まれた移行 ─────────────────────────────────────────────────

  /** 行き先。'current' からなら選ばれた種類、未移行のデータからなら今の保存先 */
  async function destOf({ from, to }) {
    if (from !== 'current') return here();
    if (to === 'plus') return plusHold();
    if (to === 'server') return serverHold();
    if (isPc(here())) throw new ItemError('INVALID', 'to');
    return (await livePcs())[0] ?? `pc:${randomUUID().slice(0, 8)}`;
  }

  async function run({ kind, from, to, peer, addOnly }) {
    if (kind === 'restore') return restore(serverHold());
    const dest = await destOf({ from, to });
    if (!dest || kindOf(dest) !== to) throw new ItemError('OFFLINE');
    // ほかの PC の同意は、確認した人・保存先・この PC の組にだけ有効。
    if (peer && (peer.uid !== ledger.state.user || peer.uid !== (plus()?.uid ?? null) || peer.dest !== dest
      || !isMine(dest) || peer.source !== (from === 'current' ? here() : from) || !isPc(peer.source))) throw new ItemError('FORBIDDEN');
    const sources = kind === 'merge' ? [here(), ...(await leftOf(ledger.state)).filter(({ online }) => online).map(({ id }) => id)] : [from === 'current' ? here() : from];
    for (const source of new Set(sources)) {
      if (source === dest) continue;
      if (!isMine(source)) throw new ItemError('FORBIDDEN');
      if (await transfer(source, dest, kind, addOnly)) await finish();
    }
  }

  function begin() {
    const from = request.from === 'current' ? here() : request.from;
    if (!from || !isMine(from)) throw new ItemError('INVALID', 'from');
    const to = request.to === 'server' ? { kind: 'server', name: server()?.name ?? '' } : { kind: request.to, name: '' };
    shown = { kind: request.kind, from: placeOf(from), to, status: 'running', renamedBots: [] };
    running = true;
    void inTurn(async () => {
      try {
        await settle();
        await clean();
        await run(request);
        if (request.addOnly) adopting = false;
        shown = request.addOnly ? null : { ...shown, status: 'done' };
      } catch (error) {
        let moved = false;
        const later = error instanceof Busy && error.closed?.to;
        try {
          moved = await settle();
          await clean();
          if (later) await follow();
          // まとめる途中で返事だけを失った時は、残りの場所を続ける
          if (moved && request.kind === 'merge') await run(request);
        } catch (failed) { onError(failed); retryLater(); }
        // 移ることは決まっている。つなぎ先を替えるのを、つながるまで試し続ける
        if (ledger.state.move?.moved) return;
        if (request.addOnly) {
          // 画面には出さない
          shown = null;
          if (moved || FINAL.includes(error?.code)) adopting = false; else retryLater();
          if (!moved) onError(error);
        } else if (later) shown = null;
        else if (error instanceof Busy) shown = moveOf(error.closed ?? { by: '' });
        else if (moved) shown = { ...shown, status: 'done' };
        else {
          onError(error);
          shown = { ...shown, status: 'failed', failure: failureOf(error) };
        }
      } finally {
        running = false;
        changed();
      }
    });
    changed();
  }

  // ── 人が替わった・つながった ───────────────────────────────────────────

  /** ログイン・ログアウト。データは動かさず、開く物だけを替える */
  function switchUser(state, uid, loose) {
    // 空の PC から直接 Plus に入ると、元の組には持ち主が付かない。
    state.firstOwner ??= firstOwnerOf(state) ?? state.user ?? uid ?? undefined;
    const before = openOf(me(state));
    // 案内への返事の前に切り替えても、使っていた組を次の人の未所属の組にしない。
    claim(state, before, state.user);
    state.user = uid;
    if (uid === null) {
      // 保存先が Plus なら、ログインの画面へ。ほかは変わらない
      state.people[''] = { ...person(), at: before && !before.startsWith('plus:') ? before : null };
      return;
    }
    const known = state.people[uid];
    const one = known ?? (state.people[uid] = { ...person(), at: before && state.holds[before] && isMine(before, { ...state, people: {} }) ? before : null });
    if (known && loose && loose !== known.at && known.at?.startsWith('plus:')) {
      one.asking = loose;
      one.answered = one.answered.filter(item => item !== 'plus');
    }
  }

  /** 前の版から上げた後、初めてログインを読めた時。中身へ先に入れるので、途中で落ちても次の起動でやり直せる */
  async function ownAll(uid) {
    if (uid !== null) {
      for (const workspaceId of Object.keys(ledger.state.teams)) {
        await places.of(workspaceId).write(mirror => mirror.list('channel').flatMap(({ id, data }) => {
          const owned = withOwner(data, uid);
          return owned ? [mirror.change('channel', id, owned)] : [];
        }));
      }
    }
    ledger.update(state => ownFirst(state, uid));
  }

  /** 前の版から上げた後の 1 回だけ、この PC と Plus に分かれているかを調べる。読めなければ、次につながった時に調べる */
  async function splitNow(account, live) {
    const { split, at } = me();
    if (split !== 'check' || account?.uid !== (ledger.state.user ?? undefined)) return split;
    // 自分のサーバーにペアリングした PC の名簿は端末だけが持つ。接続前に調査済みにしない。
    if (!account || account.plan === 'none') return split;
    if (account.plan !== 'unknown' && !ready()) return null;
    if (!ready()) return split;
    try { return live.some(({ hold }) => hold === at) && await isLive(plusHold()) ? 'plus' : null; } catch (error) { onError(error); return split; }
  }

  /** 空の組から、聞かずに next を開く。数えた後に物が入った・行き先を読めない時は、元の組のままにして、後でやり直す @returns {Promise<boolean>} 開けたか */
  async function openUnasked(next) {
    const mirror = places.of(null);
    try {
      await places.switchTo(null, next, () => !isEmpty(countItems(kind => mirror.list(kind).map(({ data }) => data))));
    } catch (error) {
      onError(error);
      retryLater();
      return false;
    }
    // 台帳は開けた後に替える。その前に落ちても元は空なので、次の起動が元を開いてからやり直す
    ledger.update((state) => {
      const one = me(state);
      moveChats(state, one.at, next, now());
      one.at = next;
    });
    return true;
  }

  /** ログイン・ログアウト・契約・サーバーへの接続・入っている組織と役割が変わった時と、お知らせを見せた時に呼ぶ。聞くことが無ければ、そのまま行き先を開く */
  const refresh = () => inTurn(async () => {
    unfinished = true;
    const account = plus(), uid = account?.uid ?? null, known = account && account.plan !== 'unknown';
    if (ledger.state.unread) await ownAll(uid);
    const live = [], headed = new Set();   // headed: 聞かない移行が運ぶ見出しのある組。先に Plus を開くと置いていく
    for (const [hold, { owner }] of Object.entries(ledger.state.holds)) {
      if (!isPc(hold)) continue;
      if (await isLive(hold)) live.push({ hold, owner, used: await isUsed(hold) });
      if (adopts && hasHeading([...(await readAll(side(hold), ['heading'])).items.values()])) headed.add(hold);
    }
    const empty = hold => !live.some(item => item.hold === hold);
    const loose = live.find(({ hold, owner }) => owner === null && !(ledger.state.user && uid !== ledger.state.user && hold === here()))?.hold ?? null;
    const split = await splitNow(account, live);
    const to = serverHold(), connected = to && places.placeOf(to);
    // 前の人のデータを閉じてから、次の人の物を開く（開けなくても、前の人の物が残らない）
    if (uid !== ledger.state.user) {
      await places.switchTo(null, NONE);
      await team.closeAll();
      shown = request = null;
    }
    let next = null;
    await change((state) => {
      if (uid !== state.user) switchUser(state, uid, loose); else me(state).split = split;
      if (connected && !state.holds[to]) state.holds[to] = { owner: uid };
      const one = me(state);
      if (one.asking && (empty(one.asking) || (known && !ready()))) one.asking = null;
      if (uid && known && !one.at) {
        one.at = ready() ? `plus:${uid}` : loose ?? newPc(state);
        if (ready()) one.asking = loose;
      }
      if (!one.at || one.asking || !isPc(one.at)) return;
      const unused = !headed.has(one.at) && !live.some(({ hold, used }) => hold === one.at && used);
      next = unused && ready() && !one.answered.includes('plus') ? `plus:${uid}`
        : unused && connected && isMine(to, state) && !isAnswered(one, to) ? to : null;
      // ログインして使う分は、その人の物。聞いている間は、答えるまで PC の物
      if (!next && known && !ready()) claim(state, one.at, uid);
    }, async () => { unfinished = Boolean(next) && !await openUnasked(next); });
    // 個人の保存先につながらなくても、チームの物は開く
    try { await follow(); } catch (error) { onError(error); retryLater(); }
    await moveTeams();
    changed();
  }).catch((error) => { onError(error); retryLater(); });

  const then = fn => async (...args) => { await inTurn(() => fn(...args)); return status(); };

  return {
    status, catchUp, refresh, ownsChats,
    // 時刻のない旧台帳は、以前から参加していたものとして停止中の変更を拾う。
    chatJoinedAt(workspaceId, origin = PC) {
      const { chatJoined: joined = {} } = ledger.state;
      // 外で始めた会話の時刻が無い前の台帳では、最初の組と一緒に移ったものとする
      if (!workspaceId) return joined[origin] ?? (origin === OUTSIDE ? joined[PC] : null) ?? 0;
      return places.targetOf(workspaceId) === PC ? 0 : ledger.state.teams[workspaceId]?.joinedAt ?? 0;
    },
    /** 移行の前のページの id が、今の保存先で何という id になったか（候補。無ければ空） */
    movedPageIds: id => movedIds(ledger.state.moves ?? [], here(), id),
    get user() { return ledger.state.user; },
    // ログアウト中も、この PC で開いている組には同じ人の下書きを使う。
    // 保存先を選べないログイン画面では、誰の下書きも読まない。
    get screenOwner() {
      const { user, holds } = ledger.state, first = firstOwnerOf(ledger.state);
      const at = here();
      if (!user && !at) return null;
      const uid = user ?? holds[at]?.owner;
      // ログアウト後に新しく始めた PC の組にも、最初の人の記録は出さない。
      if (!uid) return at === PC || !first ? '' : 'hold:' + at;
      return uid === (first ?? uid) ? '' : 'user:' + uid;
    },
    get restricted() {
      const state = ledger.state;
      return here() !== PC || Boolean(state.chats) || Object.keys(state.holds).length > 1 || Object.keys(state.people).length > 1;
    },
    /** 今の保存先の名前。まだ選んでいなければ null */
    get at() { return here(); },
    /** 今の保存先と、つながっているか。件数は数えない */
    get current() { const at = here(); return at ? currentOf(at) : { id: null, kind: 'plus', name: '', link: 'ok' }; },

    async start(next) {
      if (!running && !ledger.state.move?.moved) {
        request = next;
        begin();
      }
      return status();
    },
    adopt() {
      adopting = adopts;
      adoptNow();
    },
    async retry() {
      if (!running && request && shown?.status === 'failed') begin();
      return status();
    },
    async closeMove() {
      if (!running && !ledger.state.move) shown = null;
      return status();
    },
    /** 始めたホストが戻らない時のために、元の印だけを消す。このホストが進めている物なら、決まる前に止まる */
    async cancelMove() {
      const at = side(here()), closed = await readClosed(at);
      if (closed?.data.to === null) await putClosed(at, closed.rev, null);
      if (shown?.startedOn !== undefined) shown = null;
      changed();
      return status();
    },

    decline: then(async ({ merge = false } = {}) => {
      const one = me(), at = here();
      if (await restorable().catch(() => null)) return change(state => { add(me(state).answered, `restore:${serverHold()}`); });
      const ask = at && askOf(one, at, (await lookHere(at)).contents);
      if (!ask) return undefined;
      const dest = ask === 'plus' ? plusHold() : serverHold();
      // この PC から追加する［あとで］だけ行き先を開く。自分のサーバーと「まとめる」は元のまま。
      const opens = isPc(at) && !merge && !splitOf(one) && await isLive(dest);
      return change((state) => {
        const next = me(state);
        if (merge && ask === 'server') next.split = ask;
        add(next.answered, ask);
        claim(state, at, state.user);
        // この PC の会話は残し、外で始めた会話だけが行き先に移る
        if (opens) {
          next.at = dest;
          (state.chatJoined ??= {})[OUTSIDE] = now();
        }
        next.asking = null;
      });
    }),
    /** ［この PC に保存して始める］。この PC に未移行のデータがあれば、それを開く */
    startHere: then(async () => {
      const [live] = await livePcs();
      // ログアウト後の新規開始では、前の人の Plus の物は引き継がない。
      const from = ledger.state.user && here() === plusHold() ? here() : null;
      let dest = live, channels = {};
      if (from && places.targetOf(null) === from) {
        // 本文がこの PC にあるスレッドを開くためのチャンネルだけ、手元の写しから補う。
        const cached = places.of(null).list('channel');
        const { roots } = await countRows(from, ownsChats, cached.map(({ id, data }) => ({ id, ...data })));
        if (roots?.size) {
          if (!dest) {
            ledger.update(state => { dest = newPc(state); });
            openPc(dest);
          }
          const items = new Map(cached.filter(c => roots.has(c.id)).map(c => ['channel\n' + c.id, { ...c, kind: 'channel' }]));
          ({ channels } = await copyItems({ items }, side(dest), { before() {} }));
        }
      }
      await change((state) => {
        const one = state.people[userOf(state)] ??= person(), next = dest ?? newPc(state);
        if (from) moveChats(state, from, next, now());
        Object.assign(one, { at: next, asking: null, answered: one.answered.filter(item => item !== 'plus') });
        claim(state, one.at, state.user);
      });
      if (Object.keys(channels).length) await onMoved({ channels, pages: {} });
    }),
    /** つながらない保存先の行を外す。つながる物は外さない */
    removeLeft: then(async id => change((state) => {
      if (places.placeOf(id) || !isMine(id)) return;
      delete me(state).seen[id];
      if (id !== openOf(me(state))) delete state.holds[id];
    })),
    deletePrevious: then(async () => {
      const { previous } = me();
      if (!previous) return;
      // 契約が終わった後の Plus は読むだけ
      if (kindOf(previous.hold) === 'plus' && !ready()) throw new ItemError('FORBIDDEN');
      const holds = [previous.hold, ...Object.keys(ledger.state.holds).filter(hold => isPc(hold) && hold !== previous.hold && hold !== here() && isMine(hold))];
      for (const hold of holds) {
        const closed = await readClosed(side(hold));
        if (!closed?.data.to) continue;
        if (isPc(hold) && hold !== PC) {
          await dropPc(hold);
          ledger.update((state) => { delete state.holds[hold]; });
        } else await erasePrevious(hold, closed);
      }
      ledger.update((state) => { me(state).previous = null; });
      changed();
    }),

    async close() {
      closing = true;
      clearTimeout(timer);
      await tail;
      for (const store of stores.values()) store.close();
    },
  };
}
