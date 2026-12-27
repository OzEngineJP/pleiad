// 個人のデータの保存先（move.mjs）を、本物の Plus・自分のサーバー・この PC につなぐ。core/server.mjs が 1 つ持つ。
// 組織のクラウドのホストには個人のデータが無いので、作らない。
//
//   Plus       ログイン中の人の置き場を provide する。要求のたびに、まだ同じ人かを確かめる
//   サーバー   中継につながった時に provideServer が来る
//   追いつく   人・契約が変わったら refresh、つながった時と、今の保存先に移行の印が付いた時は catchUp
import fs from 'node:fs';
import path from 'node:path';
import { createItemsClient } from '../../relay/items/client.mjs';
import { CLOSED, ItemError } from '../../relay/items/contract.mjs';
import { LIMITS } from '../../relay/rows/contract.mjs';
import { relayHost } from '../../web/remote-parts.mjs';
import { createRowsClient } from '../../web/rows/client.mjs';
import { personalPlan, personalWriteBlock } from '../../web/plus-profile.mjs';
import { tenantKind, tenantWorkspace } from '../../web/workspace-key.mjs';
import { createPlusWorkspacePages, listWorkspaceTenants } from '../plus/workspace-pages.mjs';
import { openWorkspaceStore } from '../workspace-data/index.mjs';
import { blocksOf, createPageDocument } from '../workspace-data/document.mjs';
import { fromBase64, WorkspaceError } from '../workspace-data-core/validation.mjs';
import { readClosed } from './copy.mjs';
import { PC, scopeOf, viewer } from './index.mjs';
import { createDataPlace } from './move.mjs';
import { plusPages, storePages } from './pages.mjs';

const PC_PAGES = /^place-([0-9a-f]{8})$/;
/** 状態を続けて読む間は、Plus の一覧を数え直さない */
const COUNT_MS = 10_000;
/** 組織の一覧を読めなかった後、読み直すまで。一覧が分からない間は、新しく入った組織の物を開けない */
const TEAMS_RETRY_MS = 30_000;
const NO_ROWS = Object.freeze({ sessions: 0, cloud: 0, otherHosts: 0 });

/** この PC にある、全部の組のページのフォルダー */
const pagesDirOf = (dataDir, hold) => (hold === PC ? dataDir : path.join(dataDir, `place-${hold.slice('pc:'.length)}`));
/** この PC の全部の組のページを開く。どの人の物かは問わない（使われていない添付の整理に使う） */
export function openAllPages(dataDir) {
  const dirs = [dataDir, ...fs.readdirSync(dataDir).filter(name => PC_PAGES.test(name)).map(name => path.join(dataDir, name))], stores = [];
  try {
    for (const dir of dirs) stores.push(openWorkspaceStore(dir));
    return stores;
  } catch (error) {
    for (const store of stores) store.close();
    throw error;
  }
}

/**
 * @param {object} o
 * @param {string} o.dataDir
 * @param {() => string} o.hostId 今のこのホストの id（this-host.mjs）
 * @param {(id: string) => boolean} o.isThisHost
 * @param {Awaited<ReturnType<import('./index.mjs').openPlaces>>} o.places
 * @param {(file: string) => object} o.openStore この PC のファイル 1 つを開く
 * @param {ReturnType<import('../plus/session.mjs').createPlusSession>} o.session
 * @param {{ tenantId: string, cloudHostId: string, generation: number, token: string, uid: string }|null} [o.cloud] 個人のクラウドのホストの資格。組織では渡さない
 * @param {string} o.apiBase
 * @param {string} o.appVersion
 * @param {Function} o.localRows 組に属するこのホストの会話の件数とスレッドのあるチャンネル
 * @param {() => { run: (operation: string, input: object) => Promise<any> }|null} o.serverPages つながっている自分のサーバーのページ
 * @param {(url: string) => Promise<boolean>} o.usesServer その中継を自分のサーバーとして使う設定か。つながっていなくても答える
 * @param {() => Promise<string|null>} o.personalTenant ログイン中の人の、Plus の個人のワークスペース
 * @param {() => Promise<string|null>} o.cloudHostId ログイン中の人の、個人のクラウドのホスト
 * @param {() => Promise<void>} o.confirmShared このホストを入れている組織を読み終える
 * @param {(workspaceId: string) => boolean} o.isShared その組織に、このホストを入れているか
 * @param {(value: unknown) => void} o.pinVoices この PC の外へ出すブロックが指す、声の特徴を残す
 * @param {(hostId: string) => string} o.hostName 分からなければ空
 * @param {(moved: { channels: Record<string, string>, pages: Record<string, string> }) => Promise<void>} o.onMoved
 * @param {() => void} o.onChange 状態が変わった
 * @param {(code: string) => void} o.onError 続けて同じなら 1 回だけ
 */
export function createPlaceHost({ dataDir, hostId, isThisHost, places, openStore, session, cloud = null, apiBase, appVersion, localRows, serverPages, usesServer, personalTenant, cloudHostId,
  confirmShared, isShared, pinVoices, hostName, onMoved, onChange, onError }) {
  let started = false;        // 保管してあるログインを読み終えたか。それまでは、ログアウト中と見分けられない
  let readOnly = false;
  let plusUid = null;         // 置き場を渡してある人
  let serverUrl = null;
  let noticedUids = [];
  let orgs = null;            // { uid, list }
  let readyForRows = false;
  let person = '';            // refresh に渡し終えた、人と契約
  let said = null;
  const counted = new Map();
  const personalCloud = cloud?.tenantId && cloud?.uid ? cloud : null;
  const currentUid = () => personalCloud?.uid ?? session.owner()?.uid ?? null;

  function failed(error) {
    const code = String(error?.code ?? error?.name ?? 'Error');
    if (code !== said) onError(code);
    said = code;
  }

  // ── Plus ──────────────────────────────────────────────────────

  /** ログイン中の人。ログアウト中は null、保管してあるログインをまだ読めていなければ undefined */
  function plus() {
    if (personalCloud) return { uid: personalCloud.uid, plan: 'active' };
    if (!session.known()) return undefined;
    const owner = session.owner();
    if (!owner) return null;
    const { account } = session.snapshot();
    return { uid: owner.uid, plan: !owner.expired && account?.uid === owner.uid ? personalPlan(account) : 'unknown' };
  }

  /** uid の人の物としてだけ送る。途中で別の人に替わったら、送らずに投げる */
  const sendAs = (uid, valid = () => true) => {
    if (personalCloud) return async (route, init) => {
      if (uid !== personalCloud.uid || !valid()) throw new ItemError('UNAUTHORIZED');
      return fetch(apiBase + route, { ...init, redirect: 'error',
        headers: { ...init.headers, authorization: `Bearer ${personalCloud.token}`, 'x-pleiad-cloud-host': `${personalCloud.tenantId}.${personalCloud.cloudHostId}.${personalCloud.generation}`,
          'x-pleiad-client': `desktop/${appVersion}`, 'x-pleiad-admission': '2' } });
    };
    return async (route, init) => {
      const attempt = async (force) => {
        const token = await session.getIdToken({ force });
        if (session.owner()?.uid !== uid || !valid()) throw new ItemError('UNAUTHORIZED');
        return fetch(apiBase + route, { ...init, redirect: 'error',
          headers: { ...init.headers, authorization: `Bearer ${token}`, 'x-pleiad-client': `desktop/${appVersion}`, 'x-pleiad-admission': '2' } });
      };
      const response = await attempt(false);
      if (response.status !== 401) return response;
      await response.body?.cancel();
      return attempt(true);
    };
  };

  // 打ち切った後も、順番待ちの移行確認や写しの再試行がある。前の組を閉じて
  // 台帳の人がログインと一致するまで、次の読み書きも通信できない時と同じに扱う。
  function forCurrentPerson(place) {
    const guard = call => async (...args) => {
      if (known() && data.user !== currentUid()) throw new ItemError('OFFLINE');
      return call(...args);
    };
    return { ...place, read: guard(place.read), write: guard(place.write) };
  }

  // 写しは前の通信が終わるまで切り替わらない。契約だけが変わった時は止めない。
  function cancelPrevious(uid) {
    if (plusUid && plusUid !== uid) places.placeOf(`plus:${plusUid}`)?.cancelPending();
    if (serverUrl && data.user !== uid) places.placeOf(`server:${serverUrl}`)?.cancelPending();
  }

  function providePlus() {
    const owner = session.owner(), uid = personalCloud?.uid ?? (owner && !owner.expired ? owner.uid : null);
    const grace = !personalCloud && plus()?.plan === 'grace';
    if (uid === plusUid && readOnly === grace) return;
    readOnly = grace;
    if (plusUid && uid !== plusUid) places.provide(`plus:${plusUid}`, null);
    counted.clear();
    plusUid = uid;
    if (uid) {
      // 契約だけが変わっても、進行中の読み書きを同じクライアントで追い続ける。
      const client = places.placeOf(`plus:${uid}`) ?? forCurrentPerson(createItemsClient(sendAs(uid)));
      places.provide(`plus:${uid}`, { ...client, personalReadOnly: grace });
    }
  }

  const emptyPages = Object.freeze({
    count: async () => 0, roots: async () => [],
    export: async () => ({ externalIds: [], attachments: [], databases: [], rows: [], comments: [], pages: [] }),
    import: async (bundle) => {
      if (bundle.pages.length) throw new ItemError('OFFLINE', 'pages');
      return {};
    },
    remove: async () => {}, erase: async () => {},
  });

  function plusRunOf(uid) {
    let opened;
    return async (operation, input) => {
      opened ??= personalTenant().then((tenantId) => {
        if (!tenantId) throw new ItemError('OFFLINE');
        return createPlusWorkspacePages({ session, dataDir, fixed: { uid, tenantId }, onWrite: (_operation, value) => pinVoices(value) });
      });
      return (await opened).run(operation, input);
    };
  }

  // ── ページと件数 ─────────────────────────────────────────────────

  const pcRun = hold => async (operation, input) => {
    const store = openWorkspaceStore(pagesDirOf(dataDir, hold));
    try { return await store[operation](input); } finally { store.close(); }
  };
  const pcPages = hold => storePages(pcRun(hold));

  function pinBundle({ pages }) {
    for (const { snapshot } of pages) {
      const doc = createPageDocument(fromBase64(snapshot));
      try { pinVoices(blocksOf(doc)); } finally { doc.destroy(); }
    }
  }

  function runOf(hold) {
    if (hold.startsWith(PC)) return pcRun(hold);
    if (hold.startsWith('plus:')) return hold === `plus:${plusUid}` ? plusRunOf(plusUid) : null;
    if (!serverUrl || hold !== `server:${serverUrl}`) return null;
    return async (operation, input) => {
      const pages = serverPages();
      if (!pages) throw new ItemError('OFFLINE');
      if (operation === 'importWorkspace') pinBundle(input.bundle);
      return pages.run(operation, input);
    };
  }

  function pagesOf(hold) {
    const run = runOf(hold);
    if (!run) return null;
    if (!hold.startsWith('plus:')) return storePages(run);
    return personalCloud ? emptyPages : plusPages(run);
  }

  async function rowsOnPlus(uid) {
    const client = createRowsClient(sendAs(uid)), cloud = await cloudHostId(), found = { ...NO_ROWS };
    let cursor = null;
    do {
      const page = await client.list({ cursor, limit: LIMITS.listMax });
      for (const row of page.rows) {
        if (isThisHost(row.hostId)) continue;
        found.sessions++;
        if (row.hostId === cloud) found.cloud++;
        else found.otherHosts++;
      }
      cursor = page.next;
    } while (cursor);
    return found;
  }
  /** 自分のサーバーの一覧は端末の資格でしか読めないので、このホストの分だけを数える */
  async function countRows(hold, owns, channels) {
    const local = await localRows(owns, channels);
    if (hold.startsWith('server:')) return { ...NO_ROWS, ...local, otherHosts: null };
    if (!hold.startsWith('plus:')) return { ...NO_ROWS, ...local };
    const combined = remote => ({ ...remote, ...local, sessions: remote.sessions + local.sessions });
    const last = counted.get(hold);
    if (last && Date.now() - last.at < COUNT_MS) return combined(last.found);
    if (hold === `plus:${plusUid}`) {
      // クラウドの資格では、人の一覧としての rows/list は読めない。個人の移行では行の件数で行き先を選ばない。
      if (personalCloud) return { ...NO_ROWS, ...local, otherHosts: null };
      try {
        const found = await rowsOnPlus(plusUid);
        counted.set(hold, { at: Date.now(), found });
        return combined(found);
      } catch (error) { failed(error); }
    }
    if (hold !== data.at) throw new ItemError('OFFLINE');
    return { ...NO_ROWS, ...local, otherHosts: null };
  }

  // ── 組織 ──────────────────────────────────────────────────────

  function teams() {
    if (personalCloud) return [];
    return orgs && orgs.uid === plusUid ? orgs.list.map(org => ({ ...org, shared: isShared(org.workspaceId) })) : null;
  }
  async function readTeams() {
    const uid = plusUid;
    if (!uid || personalCloud) { orgs = null; return; }
    const tenants = await listWorkspaceTenants(session.client, uid);
    await confirmShared();
    if (uid === plusUid) orgs = { uid, list: tenants.filter(row => tenantKind(row) === 'organization').map(row => ({ workspaceId: tenantWorkspace(row), role: row.role ?? null })) };
  }

  const data = createDataPlace({
    dataDir, hostId, isThisHost, places, openStore, pagesOf, countRows, plus, usesServer, teams, hostName, onMoved, onChange, onError: failed,
    server: () => (serverUrl ? { id: serverUrl, name: relayHost(serverUrl) } : null),
    noticed: uid => noticedUids.includes(uid),
    dropPages: async hold => { fs.rmSync(pagesDirOf(dataDir, hold), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); },   // wait: ほかのプログラムが読んでいる最中のファイル（Windows）
  });

  // ── 追いつく ────────────────────────────────────────────────────

  /** ログインの保管が読めない間は、誰か分からない。ログアウトとはみなさず、前の人のまま待つ */
  const known = () => started && (personalCloud || session.known());

  let teamsSeen = 'null', teamsTimer = null;
  async function followTeams() {
    clearTimeout(teamsTimer);
    try { await readTeams(); } catch (error) {
      failed(error);
      clearTimeout(teamsTimer);
      teamsTimer = setTimeout(() => { if (known()) void followTeams(); }, TEAMS_RETRY_MS);
      teamsTimer.unref();
    }
    await applyTeams();
  }
  async function applyTeams() {
    const now = JSON.stringify(teams());
    if (now === teamsSeen || !known()) return;
    teamsSeen = now;
    await data.refresh();
  }

  /** ログイン・ログアウト・契約・組織の変化 */
  async function follow() {
    if (!known()) return;
    cancelPrevious(plus()?.uid ?? null);
    providePlus();
    const now = JSON.stringify([plus(), plusUid]);
    if (now !== person) {
      person = now;
      await data.refresh();
    }
    await followTeams();
  }

  // 人に聞かず Plus の個人の置き場へ移り、クラウドに残っている物を足す。閉じた Plus（ほかの保存先へ移した印）には足さない。
  // 会話があるだけの PC の組は「使っている」ので、refresh は聞こうとして移らない
  async function adoptCloud() {
    const at = data.at;
    if (!at?.startsWith(PC)) return;
    const hold = `plus:${personalCloud.uid}`, place = places.placeOf(hold);
    if (!place || await readClosed({ place, scope: scopeOf(null), viewer })) return;
    const now = await data.status();
    if (now.move?.status === 'running') return;
    await data.start({ kind: 'move', from: 'current', to: 'plus' });
  }

  const stops = [
    session.onChange(({ type }) => { if (['config', 'signedIn', 'signedOut', 'account'].includes(type)) void follow(); }),
    places.onChange((workspaceId, marks) => {
      if (!started || workspaceId !== null || (marks?.length && !marks.some(({ kind }) => kind === CLOSED))) return;
      if (places.of(null).get(CLOSED, CLOSED)) void data.catchUp();
      else if (!marks || !marks.length) onChange();
    }),
  ];

  return {
    /** 操作 place.* の本体（ctx.place） */
    data, sendAs,
    get writeBlock() { return personalWriteBlock(data.current.kind, !personalCloud && session.owner()?.expired, plus()?.plan); },
    get rowTarget() {
      if (!known() || !readyForRows) return null;
      return data.at;
    },
    get serverTarget() { return serverUrl && `server:${serverUrl}`; },
    /** 途中で止まった移行を片付け、今の人の物を開く @param {{ signIn: Promise<unknown>, noticed: string[] }} o signIn: 保管してあるログインの読み込み */
    async start({ signIn, noticed }) {
      noticedUids = noticed;
      if (personalCloud) providePlus();
      await data.catchUp();
      await signIn;
      started = true;
      await follow();
      readyForRows = true;
      if (personalCloud) void adoptCloud().catch(failed);
      onChange();
    },
    /** 自分のサーバーにつながった（place）・切れた（null）。target は 'server:<中継の URL>' */
    provideServer(target, place) {
      const url = target.slice('server:'.length);
      if (place) serverUrl = url; else if (serverUrl === url) serverUrl = null;
      places.provide(target, place && forCurrentPerson(place));
      if (!place) return onChange();
      if (known()) void data.refresh();
      return void data.catchUp();
    },
    /** Plus へ保存するお知らせを見せた人が変わった */
    noticed(uids) {
      if (JSON.stringify(uids) === JSON.stringify(noticedUids)) return;
      noticedUids = uids;
      if (known()) void data.refresh();
    },
    /** 使う組織を切り替えた。作ったばかり・入ったばかりの組織のこともあるので、一覧を読み直す */
    teamsChanged() { if (known()) void followTeams(); },
    /** このホストを入れている組織が変わった（isShared の答えが変わった）。読み直しの中からも来るので、ここでは読まない */
    sharedChanged() { void applyTeams(); },
    /** 今の保存先がこの PC の時だけ、そのページを開く。ほかの保存先の人に、この PC に残る控えや別の人の物を見せない */
    openPages() {
      const { at } = data;
      if (!at?.startsWith(PC)) throw Object.assign(new WorkspaceError('UNAVAILABLE', 'The personal pages are not on this PC'), { status: 503 });
      return openWorkspaceStore(pagesDirOf(dataDir, at));
    },
    /** 今の個人の保存先（この PC・Plus・自分のサーバー）のページの操作を呼ぶ口 */
    currentPagesRun() {
      const run = data.at && runOf(data.at);
      if (!run) throw Object.assign(new WorkspaceError('UNAVAILABLE', 'The personal pages are unavailable'), { status: 503 });
      return run;
    },
    /** 今の保存先が、つながっている自分のサーバーの時だけ、そのページ */
    ownPages: () => (serverUrl && data.at === `server:${serverUrl}` ? serverPages() : null),
    async close() {
      for (const stop of stops) stop?.();
      started = false;
      cancelPrevious();
      clearTimeout(teamsTimer);
      await data.close();
    },
  };
}
