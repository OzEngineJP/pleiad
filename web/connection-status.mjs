import { remoteInfo } from './remote-shell.mjs';
import { versionReload } from './interrupt.mjs';

export const DISCONNECT_DELAY_MS = 1500;

// 接続の状態の見せ方。困っているときだけ、困り方で 2 段に分けて出す。
//
//   切れた（自動で戻る見込みがある）: 1.5 秒続いたら、脇の下と入力欄の上に同じ一行「接続が切れました。再接続しています…」。
//     入力欄の上の一行は脇が見えていないときだけ見せる（style.css の .conn-note）。1.5 秒ごとに開き直す（client.mjs の connect）
//   操作が要る（このページのトークンが古い）: 続けて 2 回開けなかったら HTTP で 1 回だけ確かめる（check）。
//     401 なら再接続をやめ、入力欄の上に強い字の見出しと次の一手（起動時に表示された URL で開き直す）、「再確認」を出す。
//     脇の幅によらず出し、送信は押せなくする（blocksSend）。押したら「確認しています…」→ 確かめた時刻と結果をその場に書く
//   スマホのアプリで線が止まった（取り消し・外された・止められた・上限・更新が要る・ログアウト）: 待っても戻らない。
//     回る印も「再接続しています」も出さず、開き直さない。入力欄の上に強い字の見出しと次の一手（モバイルの殻なら「ホストの一覧へ」）。
//     Plus が止まっている（paused）は待つ状態: 「一時的に止まっています（再開を待っています）」の一行。どちらも脇の幅によらず出し、送信は押せない。
//     線が戻ったら（接続中・接続済み・中継やホストを待つ）、すぐ開き直して上の「切れた」に戻る
//   Plus のブラウザーで、ホストにつなぐ前に止まっている・待っている（クラウドのホストが止まっている・起動中・使える PC が無い…）:
//     「切れた」ではない（つながっていたものが切れたのではない）。回る印も「再接続しています」も出さず、理由と次の一手を出す。
//     待っている間（起動中など）は回る印の一行、操作が要るときは入力欄の上の案内に押せるボタン（setHostNotice。文言は app.hostNotice.*）。
//     どちらも脇の幅によらず出し、送信は押せない
//
// 読み上げは画面外の role=status（live）1 か所だけ。切れたとき・戻ったとき・案内に替えたとき・確かめた結果を 1 回ずつ読む。
// 表示する状態は present へ、読み上げる文は announce へ渡す。

/**
 * @param {object} o
 * @param {(key: string, opts?: object) => string} o.t
 * @param {(ms: number) => string} o.time  確かめた時刻の書き方（HH:MM）
 * @param {(view: object) => void} o.present
 * @param {(text: string) => void} o.announce
 * @param {() => Promise<'ok'|'denied'|'unreachable'>} o.check  今のトークンが HTTP で通るか
 * @param {() => void} o.reconnect  WebSocket を開き直す
 * @param {() => void} [o.onChange] 送信の押せる・押せないが変わったとき
 * @param {() => void} [o.leave]    戻る（モバイルの殻の backToHosts）。無ければ止まった案内にボタンを出さない
 */
/** 待っても戻らない線の状態（core/remote/device-link.mjs・Android の DeviceLink）。stopped は窓を開いた直後にも出るので含めない */
const STOP_STATES = new Set(['revoked', 'reapprove', 'removed', 'blocked', 'limit', 'update', 'signed-out']);

export function createConnectionStatus({ present, announce, t, time, check, reconnect, onChange = () => {}, leave = null,
  delay = DISCONNECT_DELAY_MS, retryMs = 1500, minBusy = 500, doneMs = 6000, setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now() }) {
  let phase = 'online';     // online | down（自動で戻る見込み）| stale（トークンが古い）
  let shown = false;        // 切れた一行を出したか（1.5 秒続いた）
  let socketOpen = false;   // 今の WebSocket が一度でも開いたか
  let failedOpens = 0;      // 続けて開けなかった回数
  let checking = false;
  let reason = null;        // スマホのアプリで、中継・ホストにつながらない理由（relay | host）
  let held = null;          // スマホのアプリで線が止まっている状態（STOP_STATES の 1 つ | paused）。この間は開き直さない
  let hostNotice = null;    // Plus のブラウザーで、ホストにつなぐ前に止まっている・待っている理由 { id, wait, action, hint, params, run }（web/plus-host-link.mjs が決める。params は文言に差し込む値）
  // 組織のワークスペースで、選んだホストでは送れない理由 { id, params, action, run }（web/workspace-host-notice.mjs が決める）。
  // 線の状態とは別: 開き直しの時計を止めず、ready でも消さない。ほかの案内が出ている間はそちらを先に出す
  let placeNotice = null;
  let sendNotice = null;
  let result = null;       // 案内の中の確認の結果 { kind: checking | stale | unreachable, at }
  let manual = false;       // 「再確認」から戻ろうとしている
  let done = null;          // 「再確認」から戻った時刻（しばらく出して消す）
  let showTimer = null, retryTimer = null, doneTimer = null;

  const lostText = () => (reason === 'relay' ? t('app.connLostRelay') : reason === 'host' ? t('app.connLostHost') : t('app.connLost'));
  const staleText = () => `${t('app.authStale.title')} ${t('app.authStale.body')}`;
  // i18n-dynamic: app.remoteStop.
  const heldHead = () => (held === 'paused' ? t('app.remotePaused') : t(`app.remoteStop.${held}.title`));
  const heldText = () => (held === 'paused' ? heldHead() : `${heldHead()} ${t(`app.remoteStop.${held}.body`)}`);
  // i18n-dynamic: app.hostNotice.
  const hostTitle = () => t(`app.hostNotice.${hostNotice.id}.title`, hostNotice.params);
  // i18n-dynamic: app.hostNotice.
  const hostBody = () => (hostNotice.wait ? '' : t(`app.hostNotice.${hostNotice.id}.body`, hostNotice.params));
  const hostText = () => (hostNotice.wait ? hostTitle() : `${hostTitle()} ${hostBody()}`);
  function hostView() {
    const { id, wait, action } = hostNotice;
    const title = hostTitle();
    // 待っている間は入力欄の上に 1 か所だけ（切れた一行のように、脇と入力欄の上に二重に出さない）
    if (wait) return { kind: 'wait', text: title };
    return { kind: 'host', id, side: title, title, text: hostBody(), action: action ?? '',
      // i18n-dynamic: app.hostNotice.
      actionLabel: action ? t(`app.hostNotice.${id}.action`) : '' };
  }
  function resultText() {
    if (!result) return '';
    if (result.kind === 'checking') return t('app.authStale.checking');
    const at = { time: time(result.at) };
    return result.kind === 'stale' ? t('app.authStale.stillStale', at) : t('app.authStale.unreachable', at);
  }
  function render() {
    if (sendNotice) {
      const { id, title, text, actionLabel, action, secondary } = sendNotice;
      return present({ kind: 'host', id, title, text, actionLabel, action, secondaryLabel: secondary?.label, sendBlocked: true });
    }
    if (hostNotice) return present(hostView());
    if (held) {
      const kind = held === 'paused' ? 'paused' : 'stop';
      const title = heldHead();
      return present({ kind, side: title, title, text: kind === 'stop' ? t(`app.remoteStop.${held}.body`) : '',
        actionLabel: kind === 'stop' && leave ? t('app.remoteStop.back') : '' });
    }
    if (phase === 'stale') {
      const title = t('app.authStale.title');
      return present({ kind: 'stale', side: title, title, text: t('app.authStale.body'),
        result: resultText(), checking: result?.kind === 'checking', actionLabel: t('app.authStale.recheck') });
    }
    if (phase === 'down' && shown) {
      const text = lostText();
      return present({ kind: 'lost', text, side: text });
    }
    if (placeNotice) {
      const { id, params, action } = placeNotice;
      // i18n-dynamic: app.hostNotice.
      return present({ kind: 'host', id, side: '', title: t(`app.hostNotice.${id}.title`, params), text: t(`app.hostNotice.${id}.body`, params),
        // i18n-dynamic: app.hostNotice.
        action: action ?? '', actionLabel: action ? t(`app.hostNotice.${id}.action`, params) : '' });
    }
    if (done) return present({ kind: 'done', text: t('app.reconnectedAt', { time: time(done) }) });
    present({ kind: 'hidden' });
  }

  function scheduleReconnect(ms = retryMs) {
    clearTimer(retryTimer);
    retryTimer = setTimer(() => { retryTimer = null; if (phase !== 'stale' && !held && !hostNotice) reconnect(); }, ms);
  }

  function goStale() {
    const was = phase;
    phase = 'stale';
    shown = false;
    clearTimer(showTimer); showTimer = null;
    clearTimer(retryTimer); retryTimer = null;
    render();
    if (was !== 'stale') announce(staleText());
    onChange();
  }

  /** 続けて開けなかった。トークンが通るかを HTTP で 1 回だけ確かめる */
  async function autoCheck() {
    checking = true;
    let answer;
    try { answer = await check(); } catch { answer = 'unreachable'; }
    checking = false;
    if (phase !== 'down' || held) return;
    if (answer === 'denied') return goStale();
    scheduleReconnect();
  }

  /** 案内の「再確認」。確かめている間は「確認しています…」、終わったら時刻と結果 */
  async function recheck() {
    if (phase !== 'stale' || result?.kind === 'checking') return;
    result = { kind: 'checking' };
    render();
    const started = now();
    let answer;
    try { answer = await check(); } catch { answer = 'unreachable'; }
    // 一瞬で終わっても「確認しています…」を読めるだけ残す
    const wait = minBusy - (now() - started);
    if (wait > 0) await new Promise((resolve) => setTimer(resolve, wait));
    if (phase !== 'stale') return;
    if (answer === 'ok') {
      // トークンが通った。案内をたたみ、切れた一行のまま開き直す（戻れば「再接続しました」）
      result = null;
      phase = 'down';
      shown = true;
      manual = true;
      failedOpens = 0;
      render();
      onChange();
      reconnect();
      return;
    }
    result = { kind: answer === 'denied' ? 'stale' : 'unreachable', at: now() };
    render();
    announce(resultText());
  }

  return {
    /** WebSocket が開いた（ready の前） */
    opened() { socketOpen = true; failedOpens = 0; },
    /** ready が届いた。切れた一行・案内を消し、出していたなら「再接続しました」を読む */
    ready() {
      const wasVisible = shown || phase === 'stale';
      const byHand = manual;
      hostNotice = null;
      phase = 'online';
      shown = false; manual = false; result = null; failedOpens = 0;
      clearTimer(showTimer); showTimer = null;
      clearTimer(retryTimer); retryTimer = null;
      clearTimer(doneTimer); doneTimer = null;
      done = null;
      if (byHand) {
        done = now();
        doneTimer = setTimer(() => { doneTimer = null; done = null; render(); }, doneMs);
      }
      render();
      if (wasVisible) announce(t('app.reconnected'));
      onChange();
    },
    /** WebSocket が閉じた。開き直すのはここ（トークンが古いと分かったら開き直さない） */
    closed() {
      const wasOpen = socketOpen;
      socketOpen = false;
      if (phase === 'stale') return;
      // 線が止まっている間は開き直さない（線が戻ったら setRemoteState が開き直す）
      if (held) { if (phase === 'online') phase = 'down'; shown = true; return; }
      if (!wasOpen) failedOpens++;
      if (phase === 'online') {
        phase = 'down';
        clearTimer(doneTimer); doneTimer = null; done = null;
        render();
        clearTimer(showTimer);
        showTimer = setTimer(() => {
          showTimer = null;
          if (phase !== 'down') return;
          shown = true;
          render();
          announce(lostText());
        }, delay);
      }
      if (!checking && failedOpens >= 2 && failedOpens % 2 === 0) { autoCheck(); return; }
      if (!checking) scheduleReconnect();
    },
    /**
     * スマホのアプリの線の状態（plyRemote.status / onStatus の state）。
     * 中継・ホストにつながらない間は一行の文言をバッジと同じ理由の語にそろえる。止まった・Plus が止まっている間は案内に替える
     */
    setRemoteState(state) {
      const nextReason = state === 'offline' ? 'relay' : state === 'host-offline' ? 'host' : null;
      const nextHeld = STOP_STATES.has(state) || state === 'paused' ? state : null;
      if (nextReason === reason && nextHeld === held) return;
      const was = held;
      reason = nextReason;
      held = nextHeld;
      if (held) {
        clearTimer(showTimer); showTimer = null;
        clearTimer(retryTimer); retryTimer = null;
        clearTimer(doneTimer); doneTimer = null;
        done = null; manual = false;
        if (phase === 'down') shown = true;
        render();
        if (held !== was) announce(heldText());
        onChange();
        return;
      }
      if (was) {
        // 線が戻った。ページの接続が切れたままなら、待たずに開き直す（戻れば「再接続しました」）
        failedOpens = 0;
        render();
        onChange();
        if (phase === 'down') reconnect();
        return;
      }
      render();
    },
    /**
     * Plus のブラウザーで、ホストにつなぐ前に止まっている・待っている理由（null で消す）。web/plus-host-link.mjs が決める。
     * 切れた扱いにはしない: 1.5 秒の待ちも「再接続しています」も出さず、開き直しの時計も止める（押された操作・ホストの状態の変化だけが次へ進める）
     * @param {null | { id: string, wait?: boolean, action?: string, dialog?: boolean, sendable?: boolean, run?: (action: string) => void }} next
     */
    setHostNotice(next) {
      const was = hostNotice;
      hostNotice = next ?? null;
      if (!was && !hostNotice) return;
      if (hostNotice) {
        clearTimer(showTimer); showTimer = null;
        clearTimer(retryTimer); retryTimer = null;
        clearTimer(doneTimer); doneTimer = null;
        done = null; manual = false;
        if (phase === 'down') shown = true;
        render();
        if (hostNotice.id !== was?.id) announce(hostText());
        onChange();
        return;
      }
      failedOpens = 0;
      render();
      onChange();
    },
    /**
     * 組織のワークスペースで、選んだホストでは送れない理由（null で消す）。出ている間は送れない。
     * @param {null | { id: string, params?: object, action?: string, run?: (action: string) => void }} next
     */
    setPlaceNotice(next) {
      const was = placeNotice;
      placeNotice = next ?? null;
      if (!was && !placeNotice) return;
      const changed = placeNotice?.id !== was?.id || JSON.stringify(placeNotice?.params) !== JSON.stringify(was?.params);
      render();
      if (changed && placeNotice && !hostNotice && !held && phase === 'online') {
        // i18n-dynamic: app.hostNotice.
        announce(`${t(`app.hostNotice.${placeNotice.id}.title`, placeNotice.params)} ${t(`app.hostNotice.${placeNotice.id}.body`, placeNotice.params)}`);
      }
      if (changed) onChange();
    },
    setSendNotice(next) {
      const previous = sendNotice;
      sendNotice = next;
      if (previous?.id === next?.id && previous?.title === next?.title) return;
      render();
      onChange();
    },
    get sendBlocked() { return Boolean(sendNotice); },
    /** 案内のボタン・確認のダイアログが押された（action は setHostNotice で渡したもの） */
    hostAction(action) {
      const owner = (action === 'secondary' ? sendNotice?.secondary : sendNotice) ?? hostNotice ?? placeNotice;
      try { Promise.resolve(owner?.run?.(action)).catch(() => {}); } catch {}
    },
    recheck,
    leave() { try { Promise.resolve(leave?.()).catch(() => {}); } catch {} },
    /**
     * トークンが古いと分かった間・線が止まっている間・ホストにつなげない間は送信を押せない（押しても届かない口を残さない）。
     * 送れば起動する案内（hostNotice.sendable）だけは押せる。wake: false の道（シェル）は起こさないので、その案内でも押せない
     * @param {{ wake?: boolean }} [o]
     */
    blocksSend: ({ wake = true } = {}) => Boolean(sendNotice) || phase === 'stale' || held != null || (hostNotice != null && !(wake && hostNotice.sendable)),
    /** 組織のワークスペースの案内が出ているか（送るを押したら案内のボタンへ焦点を移す。web/workspace-host-notice.mjs） */
    get placeBlocked() { return placeNotice != null; },
    get phase() { return phase; },
  };
}

/**
 * このページのトークンが HTTP で通るか（web/connection-status.mjs が、続けて開けなかったときに 1 回だけ聞く）。
 * Cookie は送らない（別のタブが新しいトークンの Cookie を置いていても、このページの WebSocket は ?token= で開くため）
 */
export async function checkToken(token) {
  try {
    const res = await fetch(`/auth-check?token=${encodeURIComponent(token)}`,
      { method: "HEAD", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(5000) });
    if (res.status === 401) return "denied";
    // サーバーは 204 か 401 だけを返す。ほかの値（ブラウザーのリモートの SW の 403・503 など）は、ホストまで届いていない
    return res.ok || res.status === 304 ? "ok" : "unreachable";
  } catch { return "unreachable"; }
}

/** @param {Omit<Parameters<typeof createConnectionStatus>[0], 'check' | 'leave'> & { token: string, remote: any }} options */
export function createClientConnectionStatus({ token, remote, ...options }) {
  return createConnectionStatus({
    ...options,
    check: () => checkToken(token),
    leave: remoteInfo(remote)?.shell === 'mobile' && typeof remote.backToHosts === 'function'
      ? () => remote.backToHosts() : null,
  });
}

/** 版の違うサーバーにつながったら、入力欄の下書きを保存してから読み直す。読み直すなら true（docs/specs/desktop.md） */
export function reloadForVersion(servedBuild, ready, saveDraft, reload) {
  let done = null;
  try { done = sessionStorage.getItem("pleiad-version-reload"); } catch {}
  const key = versionReload(servedBuild, ready, done);
  if (!key) return false;
  // 印を残せない（保存が禁止されている）と、読み直しを繰り返しうるので読み直さない
  try { sessionStorage.setItem("pleiad-version-reload", key); } catch { return false; }
  Promise.race([saveDraft().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 3000))]).finally(reload);
  return true;
}

/**
 * @param {any} remote
 * @param {ReturnType<typeof createConnectionStatus>['setRemoteState']} setRemoteState
 */
export function watchRemoteReason(remote, setRemoteState) {
  if (!remoteInfo(remote)) return;
  const apply = (s) => setRemoteState(s?.state ?? null);
  Promise.resolve(remote.status?.()).then(apply).catch(() => {});
  return remote.onStatus?.(apply);
}
