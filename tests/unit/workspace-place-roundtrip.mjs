// 本物のサーバーの hostCapabilities（features.childHosts）を通る「子にも許可」の往復・古いホスト・新規会話の初期値 []・
// 会話 A→B 切り替え時の状態分離の試験（U-3-2 直し 1）。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../lib/server.mjs';
import { createTransport } from '../../web/transport.mjs';
import { createHostConnections, HOST_READY } from '../../web/host-connection.mjs';
import { createWorkspacePlace } from '../../web/workspace-place.mjs';
import { t } from '../../web/i18n.mjs';
import { writeSessions } from '../lib/data-store.mjs';

export const name = 'workspace-place-roundtrip';
export const title = '本物の hostCapabilities 経由の childHosts 往復・古いホスト表示・新規 0 台・会話ごとの状態分離';

const OWN = 'ownhostownhostownhoqgp5zic';

const waitFor = async (fn, timeoutMs = 5000, label = 'condition') => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timeout waiting for ${label}`);
};

export default async function (tt) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-u32-rt-'));
  const data = path.join(dir, 'data');
  const work = path.join(dir, 'work');
  await fs.mkdir(data, { recursive: true });
  await fs.mkdir(work, { recursive: true });
  // 既存会話: legacy-a は childHosts 欄なし（null = 従来どおり制限なし）、sess-b は ['h2'] を持つ
  writeSessions(data, {
    'legacy-a': { cwd: work, backend: 'fake' },
    'sess-b': { cwd: work, backend: 'fake', childHosts: { hosts: ['h2'], by: 'human', via: 'ui', at: '2026-12-06T00:00:00.000Z' } },
  });
  const server = await startServer({ dataDir: data, env: { PLEIAD_BACKENDS: 'fake' } });
  let transport;
  let connections;
  try {
    // 1. 実アプリの起動と同じく、WS 接続前に hostConnections と workspacePlace を組み立てる
    transport = createTransport({
      message: (k) => k,
      canSend: () => true,
      fetchBulk: async () => { throw new Error('unused'); },
    });
    let localId = '';
    connections = createHostConnections({ localHostId: () => localId, local: transport });
    let currentSid = 'legacy-a';
    let cwd = work;
    let repaints = 0;
    const remoteHosts = { h1: { name: 'Studio', online: true }, h2: { name: 'Mini', online: true }, h3: { name: 'Lab', online: true } };
    const makeController = () => createWorkspacePlace({
      connections,
      localHost: () => ({ id: localId, name: 'This PC' }),
      remoteHosts: () => remoteHosts,
      getCwd: () => cwd,
      setCwd: (p) => { cwd = p; },
      sessionId: () => currentSid,
      repaint: () => { repaints++; },
    });
    const place = makeController();
    const pending = place.place();
    await place.refresh();
    tt.ok('接続先の ID を受け取る前は作業場所を表示しても接続を作らない',
      pending.childDisabled && pending.folderUnavailable && !pending.mainHostId && !connections.openHosts().length);
    localId = OWN;
    // 接続前に 1 度呼ぶ（起動時の mountControls と同じ）
    const beforeConnect = place.place();
    tt.ok('接続前は childDisabled: true（能力が届くまで操作できない）', beforeConnect.childDisabled === true);

    // 実 WS を接続する → subscribeStatus で手元の口（OWN） が ready になり、本物の hostCapabilities を取る
    let readyFrame = null;
    transport.subscribe((frame) => { if (frame.kind === 'ready') readyFrame = frame; });
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?token=${encodeURIComponent(server.token)}`);
    transport.attach(socket, { open() {}, close() {} });
    await waitFor(() => readyFrame !== null, 5000, 'ws ready');
    const localConn = connections.hostConnection(OWN);
    await waitFor(() => localConn.state === HOST_READY && localConn.capabilities !== null, 5000, 'hostCapabilities');
    tt.ok('本物の hostCapabilities が features.childHosts: true を返す', localConn.capabilities?.features?.childHosts === true, JSON.stringify(localConn.capabilities));

    // 2. 既存会話 legacy-a（サーバー上は null = 制限なし）
    // refresh 前は childDisabled: true で操作を受け付けない
    const beforeLoad = place.place();
    tt.ok('既存会話のサーバー値が届く前は childDisabled: true', beforeLoad.childDisabled === true && beforeLoad.childHostIds.length === 0);
    place.toggleChild('h1', true);
    tt.ok('サーバー値が届く前の toggleChild は無視される', place.childHostIds.length === 0);

    await place.refresh();
    const legacyView = place.place();
    tt.ok('一覧の無い既存会話（null）は「今あるホスト全部」に展開せず childHostIds: [] かつ「子への制限なし」で別表示',
      legacyView.childDisabled === false && legacyView.childHostIds.length === 0
      && legacyView.summaryNote === t('composer.place.childUnrestricted')
      && legacyView.explanation === t('composer.place.childUnrestrictedNote'),
      JSON.stringify(legacyView));

    // null から h1 をチェック → ['h1'] を本物のサーバーへ保存 → 新しいコントローラーで読み直しても残る
    place.toggleChild('h1', true);
    await place.settle('legacy-a');
    const directRead1 = await localConn.request('sessions.childHosts', { sessionId: 'legacy-a' });
    tt.ok('本物の hostCapabilities 経由で sessions.setChildHosts が保存され、sessions.childHosts で読める',
      JSON.stringify(directRead1.hosts) === '["h1"]', JSON.stringify(directRead1));

    // 開き直し（別インスタンス）でも ['h1'] が復元され、制限なし表示は消える
    const reopened = makeController();
    await reopened.refresh();
    const reopenedView = reopened.place();
    tt.ok('開き直すと保存した ["h1"] が復元され、summaryNote（制限なし）は出ない',
      JSON.stringify(reopenedView.childHostIds) === '["h1"]' && !reopenedView.summaryNote,
      JSON.stringify(reopenedView));

    // h1 を外す → []（0 台）として保存され、null（制限なし）と区別される
    place.toggleChild('h1', false);
    await place.settle('legacy-a');
    const directRead0 = await localConn.request('sessions.childHosts', { sessionId: 'legacy-a' });
    tt.ok('チェックを全部外すと []（0 台）が保存される（null に戻らない）',
      Array.isArray(directRead0.hosts) && directRead0.hosts.length === 0, JSON.stringify(directRead0));
    const reopenedZero = makeController();
    await reopenedZero.refresh();
    const zeroView = reopenedZero.place();
    tt.ok('[]（0 台）の会話は null の「子への制限なし」と混ざらない',
      zeroView.childDisabled === false && zeroView.childHostIds.length === 0 && !zeroView.summaryNote,
      JSON.stringify(zeroView));

    // もういちど legacy-a に h1 を入れておく（次の A→B 試験用）
    place.toggleChild('h1', true);
    await place.settle('legacy-a');

    // 3. 会話 A → B 切り替え時の状態分離（A の値が B に書かれない）
    currentSid = 'sess-b';
    const bBeforeLoad = place.place();
    tt.ok('会話 A→B へ移った瞬間に A の選択を捨て、B の値が届くまで childDisabled: true',
      bBeforeLoad.childDisabled === true && bBeforeLoad.childHostIds.length === 0,
      JSON.stringify(bBeforeLoad));
    // B の値が届く前に操作しても無視され、サーバー上の B（['h2']）は変わらない
    place.toggleChild('h1', true);
    place.toggleChild('h3', true);
    await place.settle('sess-b');
    const bUnchanged = await localConn.request('sessions.childHosts', { sessionId: 'sess-b' });
    tt.ok('A→B 直後の操作で A の値が B に書かれない',
      JSON.stringify(bUnchanged.hosts) === '["h2"]', JSON.stringify(bUnchanged));

    // B のサーバー値を読んだ後、h3 を追加 → B の最新値 ['h2'] を起点に ['h2', 'h3'] が保存される
    await place.refresh();
    tt.ok('B のサーバー値 ["h2"] が読める', JSON.stringify(place.place().childHostIds) === '["h2"]');
    place.toggleChild('h3', true);
    await place.settle('sess-b');
    const bUpdated = await localConn.request('sessions.childHosts', { sessionId: 'sess-b' });
    const aStill = await localConn.request('sessions.childHosts', { sessionId: 'legacy-a' });
    tt.ok('B の保存は B の最新値を起点にし、A には影響しない',
      JSON.stringify(bUpdated.hosts) === '["h2","h3"]' && JSON.stringify(aStill.hosts) === '["h1"]',
      JSON.stringify({ a: aStill.hosts, b: bUpdated.hosts }));

    // 4. 新しい会話の初期値 []（0 台）と、作成前に選んだ一覧の保存
    currentSid = '';
    const newBlank = place.place();
    tt.ok('新しい会話は 0 台（[]）・操作可能・制限なし注記なしで始まる',
      newBlank.childDisabled === false && newBlank.childHostIds.length === 0 && !newBlank.summaryNote,
      JSON.stringify(newBlank));
    const created0 = await transport.request('newSession', { cwd: work, backend: 'fake' });
    await place.applyNewSession(created0.sessionId);
    const readNew0 = await localConn.request('sessions.childHosts', { sessionId: created0.sessionId });
    tt.ok('新しい会話（未選択）は作成直後に []（0 台）がサーバーへ保存される',
      Array.isArray(readNew0.hosts) && readNew0.hosts.length === 0, JSON.stringify(readNew0));

    // 送信前に h2 を選んでから作成 → ['h2'] が保存される
    place.toggleChild('h2', true);
    tt.ok('新しい会話で選んだ h2 が欄に載る', JSON.stringify(place.place().childHostIds) === '["h2"]');
    const created1 = await transport.request('newSession', { cwd: work, backend: 'fake' });
    await place.applyNewSession(created1.sessionId);
    const readNew1 = await localConn.request('sessions.childHosts', { sessionId: created1.sessionId });
    tt.ok('新しい会話で選んだ一覧 ["h2"] がサーバーへ保存される',
      JSON.stringify(readNew1.hosts) === '["h2"]', JSON.stringify(readNew1));

    // 4b. 指摘 A: 元の会話（sourceSessionId）がある新しい会話は、サーバーが写した一覧を [] で上書きせず refresh() で読める
    {
      const inherited = await transport.request('newSession', { cwd: work, backend: 'fake', sourceSessionId: 'sess-b' });
      // source がある未編集の新規会話では applyNewSession([]) を呼ばない → サーバーが写した ['h2','h3'] がそのまま残る
      currentSid = inherited.sessionId;
      await place.refresh();
      const readInherited = await localConn.request('sessions.childHosts', { sessionId: inherited.sessionId });
      tt.ok('元の会話（sourceSessionId）から作った新しい会話は、サーバーが引き継いだ一覧 ["h2","h3"] を refresh() で読める',
        JSON.stringify(readInherited.hosts) === '["h2","h3"]' && JSON.stringify(place.place().childHostIds) === '["h2","h3"]',
        JSON.stringify({ server: readInherited.hosts, ui: place.place().childHostIds }));
    }

    // 5. 遅延した会話 A の refresh 応答が会話 B に混ざらない（非同期の追い越し防止）
    {
      let resolveA;
      let sid = 'A';
      const fakeConn = {
        state: HOST_READY,
        capabilities: { features: { childHosts: true } },
        request: (op, args) => {
          if (op === 'sessions.childHosts' && args.sessionId === 'A') return new Promise((r) => { resolveA = r; });
          if (op === 'sessions.childHosts' && args.sessionId === 'B') return Promise.resolve({ sessionId: 'B', hosts: ['h2'] });
          return Promise.resolve({ sessionId: args.sessionId, hosts: args.hosts, changed: true });
        },
        wake: async () => {},
        onState: () => () => {},
      };
      const ctrl = createWorkspacePlace({
        connections: { hostConnection: () => fakeConn },
        localHost: () => ({ id: OWN, name: 'PC' }),
        remoteHosts: () => remoteHosts,
        getCwd: () => work,
        setCwd: () => {},
        sessionId: () => sid,
        repaint: () => {},
      });
      const readingA = ctrl.refresh();
      await waitFor(() => typeof resolveA === 'function', 1000, 'request A started');
      sid = 'B';
      await ctrl.refresh();
      resolveA({ sessionId: 'A', hosts: ['h1'] });
      await readingA;
      tt.ok('遅れて届いた A の refresh 応答が B の一覧を上書きしない',
        JSON.stringify(ctrl.place().childHostIds) === '["h2"]',
        JSON.stringify(ctrl.place().childHostIds));
    }

    // 6. 古いホスト（hostCapabilities に features.childHosts が無い）: 黙ってチェックを付けず、保存できない旨を画面に出す
    {
      const calls = [];
      const oldConn = {
        state: HOST_READY,
        capabilities: { osActions: true, hostName: 'OldPC' },
        request: (op, args) => { calls.push({ op, args }); return Promise.resolve({}); },
        wake: async () => {},
        onState: () => () => {},
      };
      const ctrl = createWorkspacePlace({
        connections: { hostConnection: () => oldConn },
        localHost: () => ({ id: OWN, name: 'OldPC' }),
        remoteHosts: () => remoteHosts,
        getCwd: () => work,
        setCwd: () => {},
        sessionId: () => 'legacy-a',
        repaint: () => {},
      });
      await ctrl.refresh();
      const oldView = ctrl.place();
      ctrl.toggleChild('h1', true);
      tt.ok('古いホストでは childDisabled: true かつ保存できない旨を画面に出し、toggleChild でもチェックが付かない',
        oldView.childDisabled === true
        && oldView.summaryNote === t('composer.place.childUnsupportedSummary')
        && oldView.explanation === t('composer.place.childUnsupported')
        && ctrl.childHostIds.length === 0
        && calls.length === 0,
        JSON.stringify({ oldView, calls }));
      // 古いホスト（capabilities !== null で features なし）では applyNewSession → settle が送信を止めない
      await ctrl.applyNewSession('old-new', []);
      let oldSettleOk = true;
      try { await ctrl.settle('old-new'); } catch { oldSettleOk = false; }
      tt.ok('古いホスト（features なし）では初期保存をスキップし、settle は送信を止めない', oldSettleOk && calls.length === 0);
    }

    // 6b. 指摘 B: 能力を読めなかった（readCapabilities が null）とき 1 回だけ読み直す。それでもだめなら settle が投げて送信を止め、回復後に再送できる
    {
      let capAttempts = 0;
      let capResult = null;
      const saved = [];
      const flakyConn = {
        state: HOST_READY,
        get capabilities() { return capResult; },
        readCapabilities: async () => {
          capAttempts++;
          if (capAttempts === 2) capResult = { features: { childHosts: true } };
          return capResult;
        },
        request: async (op, args) => { saved.push({ op, args }); return { sessionId: args.sessionId, hosts: args.hosts, changed: true }; },
        wake: async () => {},
        onState: () => () => {},
      };
      const ctrl = createWorkspacePlace({
        connections: { hostConnection: () => flakyConn },
        localHost: () => ({ id: OWN, name: 'PC' }),
        remoteHosts: () => remoteHosts,
        getCwd: () => work,
        setCwd: () => {},
        sessionId: () => '',
        repaint: () => {},
      });
      await ctrl.applyNewSession('retry-ok', []);
      await ctrl.settle('retry-ok');
      tt.ok('能力取得が 1 回目だけ null でも、1 回読み直して [] を保存できる',
        capAttempts === 2 && saved.length === 1 && JSON.stringify(saved[0].args) === JSON.stringify({ sessionId: 'retry-ok', hosts: [] }),
        JSON.stringify({ capAttempts, saved }));

      // 2 回とも null のとき: 黙って成功せず settle が投げて送信を止める。回復後に再度の settle で保存が通る
      let failAttempts = 0;
      let recovered = false;
      const saved2 = [];
      const brokenConn = {
        state: HOST_READY,
        get capabilities() { return recovered ? { features: { childHosts: true } } : null; },
        readCapabilities: async () => {
          failAttempts++;
          return recovered ? { features: { childHosts: true } } : null;
        },
        request: async (op, args) => { saved2.push({ op, args }); return { sessionId: args.sessionId, hosts: args.hosts, changed: true }; },
        wake: async () => {},
        onState: () => () => {},
      };
      const ctrl2 = createWorkspacePlace({
        connections: { hostConnection: () => brokenConn },
        localHost: () => ({ id: OWN, name: 'PC' }),
        remoteHosts: () => remoteHosts,
        getCwd: () => work,
        setCwd: () => {},
        sessionId: () => '',
        repaint: () => {},
      });
      await ctrl2.applyNewSession('retry-fail', []);
      let blocked = false;
      try { await ctrl2.settle('retry-fail'); } catch { blocked = true; }
      tt.ok('能力取得が 2 回とも null なら、新しい会話が黙って制限なしで始まらないよう settle が送信を止める',
        failAttempts === 2 && blocked && saved2.length === 0,
        JSON.stringify({ failAttempts, blocked, saved2 }));
      recovered = true;
      await ctrl2.settle('retry-fail');
      tt.ok('能力が回復したあとの再送（settle）で [] を保存して通せる',
        saved2.length === 1 && JSON.stringify(saved2[0].args) === JSON.stringify({ sessionId: 'retry-fail', hosts: [] }),
        JSON.stringify(saved2));
    }

    // 6c. 指摘 C: ポップを開いたまま再接続して能力が届いたら refresh() を呼び直し、「読み込んでいます…」のまま止まらない
    {
      let connState = 'connecting';
      let connCaps = null;
      const listeners = new Set();
      let childReads = 0;
      let repaintsC = 0;
      const reconnectingConn = {
        get state() { return connState; },
        get capabilities() { return connCaps; },
        readCapabilities: async () => connCaps,
        request: async (op, args) => {
          if (op === 'sessions.childHosts') { childReads++; return { sessionId: args.sessionId, hosts: ['h2'] }; }
          return { sessionId: args.sessionId, hosts: args.hosts, changed: true };
        },
        wake: async () => {},
        onState: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      };
      const ctrl = createWorkspacePlace({
        connections: { hostConnection: () => reconnectingConn },
        localHost: () => ({ id: OWN, name: 'PC' }),
        remoteHosts: () => remoteHosts,
        getCwd: () => work,
        setCwd: () => {},
        sessionId: () => 'sess-c',
        repaint: () => { repaintsC++; },
      });
      // 接続が切れている間にポップを開く（refresh）→ 能力が無いので読み込み待ち（childDisabled: true）
      await ctrl.refresh();
      const beforeReconnect = ctrl.place();
      tt.ok('切断中にポップを開いた直後は childDisabled: true かつ childHosts 未取得',
        beforeReconnect.childDisabled === true && childReads === 0, JSON.stringify(beforeReconnect));
      // ポップを開いたまま再接続して hostCapabilities が届く
      connState = HOST_READY;
      connCaps = { features: { childHosts: true } };
      for (const fn of listeners) fn(connState);
      await waitFor(() => !ctrl.place().childDisabled && ctrl.place().childHostIds.length === 1, 1000, 'auto refresh after reconnect');
      const afterReconnect = ctrl.place();
      tt.ok('ポップを開いたまま再接続して能力が届くと自動で refresh() し直し、["h2"] が操作可能になる',
        childReads === 1 && afterReconnect.childDisabled === false
        && JSON.stringify(afterReconnect.childHostIds) === '["h2"]' && repaintsC > 0,
        JSON.stringify({ childReads, afterReconnect, repaintsC }));
    }
  } finally {
    connections?.closeAll();
    transport?.close();
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  // 7. 審査モード（sessions.childHosts / sessions.setChildHosts を受けないホスト）では features.childHosts を返さない
  const reviewDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pleiad-u32-rev-'));
  const reviewData = path.join(reviewDir, 'data');
  const reviewServer = await startServer({ env: { AGENT_HOST_DATA: reviewData, PLEIAD_BACKENDS: 'fake', PLEIAD_REVIEW: '1' } });
  let reviewSocket;
  try {
    reviewSocket = new WebSocket(`ws://127.0.0.1:${reviewServer.port}/ws?token=${encodeURIComponent(reviewServer.token)}`);
    const caps = await new Promise((resolve, reject) => {
      reviewSocket.once('error', reject);
      reviewSocket.on('message', (raw) => {
        const msg = JSON.parse(raw);
        if (msg.kind === 'ready') reviewSocket.send(JSON.stringify({ kind: 'command', command: 'hostCapabilities', id: 'c1', args: {} }));
        if (msg.kind === 'response' && msg.id === 'c1') resolve(msg.result);
      });
    });
    assert.equal(Boolean(caps?.features?.childHosts), false);
    tt.ok('sessions.childHosts を処理しないホスト（審査モード）では hostCapabilities が features.childHosts を返さない',
      !caps?.features?.childHosts, JSON.stringify(caps));
  } finally {
    reviewSocket?.close();
    await reviewServer.stop();
    await fs.rm(reviewDir, { recursive: true, force: true }).catch(() => {});
  }
}
