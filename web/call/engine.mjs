// チャンネルの通話（C2）の中身。DOM を持たない。合図はホストの /ws（call.*、docs/specs/host.md「チャンネルの通話」）、
// 声・映像は参加者どうしの RTCPeerConnection（全員と全員の mesh。6 人まで）。画面は index.mjs が snapshot() から描く。
//   つなぎ方  後から入った人が、今いる全員へ offer を出す（入った側＝出す側）。受けた側は答えるだけで、自分からは出さない（ぶつからない）。
//             m 行は声 1・カメラ 1・画面共有 1 の 3 本を初めに作り、オン・オフは replaceTrack で替える（出し直しの交渉をしない）。
//   カメラ    640×360・24fps まで、送る速さは 0.5 Mbps まで（setParameters の maxBitrate）。
//   切れたら  出す側が restartIce で 1 回やり直す。だめなら TURN があるときだけ TURN を通す形（relay）でもう 1 回。それでもだめなら「つながらない」。
//   TURN      鍵はホストが Plus から取り、call.join・call.state の返りの ice で配る（画面は Plus を呼ばない）。call.state には持っている鍵の期限を
//             iceExpiresAt で渡し、違う鍵が返ったら、今の接続にも setConfiguration で入れる（ホストは切れる 10 分前に取り直す）。来なければ直につなぐだけ。
//   席        renewMs ごとに call.state で延ばす。延ばせなかった（CALL_NOT_JOINED・自分の left expired）なら入り直し、全員とつなぎ直す。
//             チャンネルから外された（removed・CALL_NOT_MEMBER）なら終える。
//   共有      デスクトップだけ（plyDesktop.callShare）。先に call.state の screen: true で席を取り、選んだ画面を getDisplayMedia で受ける。

export const CAMERA = Object.freeze({ width: 640, height: 360, frameRate: 24, maxBitrate: 500_000 });
/** 話しているとみなす声の大きさ（RTCRtpSynchronizationSource.audioLevel・0〜1） */
export const TALK_LEVEL = 0.04;
/** 話している印を見る間隔 */
export const LEVEL_MS = 250;
/** 3 本の m 行の並び（core/call/signal.mjs の M_LINES と同じ数） */
export const SLOTS = Object.freeze(['audio', 'camera', 'screen']);

const NO_MEDIA = Object.freeze({ audio: false, camera: false, screen: false });

/**
 * ホストが配る ice（core/ops/call.mjs の wire。{ expiresAt, servers: [{ urls, username?, credential? }] }）を RTCIceServer の並びにする。
 * 形が悪ければ null（ホストが確かめた後でも、画面でもう一度だけ見る）
 * @returns {{ iceServers: RTCIceServer[], expiresAt: string } | null}
 */
export function parseIce(got) {
  if (!got || typeof got.expiresAt !== 'string' || !got.expiresAt || got.expiresAt.length > 64) return null;
  const list = got.servers;
  if (!Array.isArray(list) || list.length < 1 || list.length > 4) return null;
  const iceServers = [];
  for (const row of list) {
    const urls = Array.isArray(row?.urls) ? row.urls : [];
    if (urls.length < 1 || urls.length > 8 || !urls.every((u) => typeof u === 'string' && /^(?:turns?|stun):[!-~]{1,500}$/.test(u))) return null;
    const server = { urls: [...urls] };
    if (typeof row.username === 'string' && row.username) server.username = row.username;
    if (typeof row.credential === 'string' && row.credential) server.credential = row.credential;
    if (urls.some((u) => /^turns?:/.test(u)) && !(server.username && server.credential)) return null;
    iceServers.push(server);
  }
  return { iceServers, expiresAt: got.expiresAt };
}

/**
 * @param {{
 *   link: { request: (op: string, args?: object) => Promise<any>, subscribe: (fn: (frame: any) => void) => () => void },
 *   channelId: string,
 *   RTCPeerConnection: any,
 *   MediaStream?: any,
 *   getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>,
 *   getDisplayMedia?: ((c: object) => Promise<MediaStream>) | null,
 *   iceServers?: RTCIceServer[],   初めの ICE のサーバー（試験用。ふだんはホストが配る ice だけ）
 *   selfLevel?: (track: MediaStreamTrack) => (() => number) | null,
 *   onChange?: () => void,
 *   now?: () => number,
 *   setInterval?: typeof setInterval, clearInterval?: typeof clearInterval,
 * }} o
 */
export function createCallEngine(o) {
  const {
    link, RTCPeerConnection: PC, getUserMedia, getDisplayMedia = null, iceServers = [],
    selfLevel = null, onChange = () => {}, now = () => Date.now(),
    setInterval: every = globalThis.setInterval.bind(globalThis), clearInterval: stopEvery = globalThis.clearInterval.bind(globalThis),
  } = o;
  const Stream = o.MediaStream ?? globalThis.MediaStream;
  let ice = [...iceServers];
  let iceExpiresAt = null;       // ホストから受け取った鍵の期限（call.state で渡し、違う鍵があるときだけ返してもらう）
  let iceRenewAt = 0;            // 新しい鍵で、TURN を通る接続と「つながらない」相手をやり直す時刻（0 = 予定なし）
  const hasTurn = () => ice.some((s) => [].concat(s?.urls ?? []).some((u) => /^turns?:/.test(String(u))));
  const config = () => ({ iceServers: ice });

  let channelId = o.channelId;
  let state = 'idle';            // idle → joining → live → ended
  let self = null;               // 自分の接続の id
  let startedAt = 0;
  let error = null;              // 終えた・できなかった理由のコード（CALL_FULL など）
  let notice = null;             // 続けられるが知らせたいこと（mic・camera・share）
  let sharing = null;            // 共有している人の id
  let max = 6;
  let renewMs = 2000;
  const media = { ...NO_MEDIA };
  /** @type {{ audio: MediaStreamTrack|null, camera: MediaStreamTrack|null, screen: MediaStreamTrack|null }} */
  const local = { audio: null, camera: null, screen: null };
  let level = null;
  let selfTalking = false;
  /** @type {Map<string, any>} */
  const peers = new Map();
  let unsubscribe = null;
  let renewTimer = null;
  let levelTimer = null;
  let rejoining = null;

  const emit = () => { try { onChange(); } catch { /* 描く側の失敗で通話を止めない */ } };
  const request = (op, args = {}) => link.request(op, { channelId, ...args });
  const send = (to, kind, body) => request('call.signal', { to, kind, ...body }).catch(() => {});

  // ---------------------------------------------------------------- 相手ごとの接続
  function peerRecord(info) {
    let p = peers.get(info.id);
    if (!p) {
      p = { id: info.id, uid: info.uid ?? null, media: { ...NO_MEDIA, ...info.media }, pc: null, offerer: false,
        // restarted・relayed は今の切れでどこまでやり直したか（つながったら戻す）。policy は接続に入れた ICE の縛り（relay にしたら戻さない）
        pending: [], restarted: false, relayed: false, policy: 'all', conn: 'new', talking: false,
        streams: { audio: null, camera: null, screen: null } };
      peers.set(info.id, p);
    } else {
      if (info.uid !== undefined) p.uid = info.uid ?? null;
      if (info.media) p.media = { ...p.media, ...info.media };
    }
    return p;
  }

  function closePeer(p) {
    if (p.pc) { try { p.pc.close(); } catch { /* 閉じかけ */ } }
    p.pc = null;
    peers.delete(p.id);
  }

  function senders(pc) { return pc.getTransceivers().slice(0, SLOTS.length); }

  function applyTracks(p) {
    if (!p.pc) return;
    senders(p.pc).forEach((tr, i) => {
      const track = local[SLOTS[i]];
      if (tr.sender.track !== track) tr.sender.replaceTrack(track).catch(() => {});
    });
    capCamera(p.pc);
  }

  /** カメラの送る速さの上限（交渉の後でないと encodings が無いので、失敗は黙って次の機会に） */
  function capCamera(pc) {
    const sender = senders(pc)[1]?.sender;
    if (!sender?.getParameters) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) return;
      if (params.encodings[0].maxBitrate === CAMERA.maxBitrate) return;
      params.encodings[0].maxBitrate = CAMERA.maxBitrate;
      sender.setParameters(params).catch(() => {});
    } catch { /* まだ交渉していない */ }
  }

  function createPc(p, offerer) {
    const pc = new PC(config());
    p.pc = pc;
    p.offerer = offerer;
    p.conn = 'connecting';
    pc.ontrack = (e) => {
      const i = pc.getTransceivers().indexOf(e.transceiver);
      const slot = SLOTS[i];
      if (!slot) return;
      const stream = new Stream([e.track]);
      p.streams[slot] = stream;
      e.track.onunmute = () => emit();
      emit();
    };
    pc.onicecandidate = (e) => {
      if (!e.candidate || !e.candidate.candidate) return;
      const c = typeof e.candidate.toJSON === 'function' ? e.candidate.toJSON() : e.candidate;
      send(p.id, 'ice', { candidate: { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null } });
    };
    pc.onconnectionstatechange = () => onConnection(p, pc);
    if (offerer) {
      for (const kind of ['audio', 'video', 'video']) pc.addTransceiver(kind, { direction: 'sendrecv' });
      applyTracks(p);
      pc.onnegotiationneeded = () => { void makeOffer(p, pc); };
    }
    return pc;
  }

  async function makeOffer(p, pc) {
    if (p.pc !== pc || pc.signalingState !== 'stable') return;
    try {
      await pc.setLocalDescription(await pc.createOffer());
      if (p.pc !== pc) return;
      await send(p.id, 'offer', { sdp: pc.localDescription.sdp });
    } catch { /* 閉じた・相手が居なくなった */ }
  }

  function onConnection(p, pc) {
    if (p.pc !== pc) return;
    const s = pc.connectionState;
    if (s === 'connected') {
      // つながった。次に切れたときも、restartIce → relay の順でやり直せるように戻す
      p.conn = 'connected';
      p.restarted = false;
      p.relayed = false;
      capCamera(pc);
      emit();
      return;
    }
    if (s !== 'failed') { if (s === 'connecting' || s === 'new') { p.conn = 'connecting'; emit(); } return; }
    // つながらない。やり直すのは出す側だけ（両方が出すとぶつかる）。受ける側は出す側のやり直しを待つ
    if (!p.restarted) {
      p.restarted = true;
      p.conn = 'connecting';
      if (p.offerer) pc.restartIce();
    } else if (!p.relayed && hasTurn()) {
      relayOnly(p, pc);
    } else {
      p.conn = 'lost';
    }
    emit();
  }

  async function onOffer(from, sdp) {
    const p = peerRecord({ id: from });
    // 自分も出していた（入り直しが重なった）なら、こちらを畳んで受ける側になる
    if (p.pc && p.offerer && p.pc.signalingState !== 'stable') { try { p.pc.close(); } catch { /* 閉じかけ */ } p.pc = null; }
    const pc = p.pc ?? createPc(p, false);
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      // 受けた m 行（声・カメラ・共有）を送りも受けもする向きにして、今の音と映像を載せる
      for (const tr of senders(pc)) { try { tr.direction = 'sendrecv'; } catch { /* 止めた行 */ } }
      applyTracks(p);
      await drainIce(p, pc);
      await pc.setLocalDescription(await pc.createAnswer());
      if (p.pc !== pc) return;
      capCamera(pc);
      await send(from, 'answer', { sdp: pc.localDescription.sdp });
    } catch { /* 形の合わない offer・閉じた接続 */ }
    emit();
  }

  async function onAnswer(from, sdp) {
    const p = peers.get(from);
    const pc = p?.pc;
    if (!pc || pc.signalingState !== 'have-local-offer') return;
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp });
      await drainIce(p, pc);
      capCamera(pc);
    } catch { /* 古い答え */ }
  }

  async function onIce(from, candidate) {
    const p = peerRecord({ id: from });
    if (!p.pc || !p.pc.remoteDescription) { p.pending.push(candidate); return; }
    try { await p.pc.addIceCandidate(candidate); } catch { /* 古い候補 */ }
  }

  async function drainIce(p, pc) {
    const list = p.pending.splice(0);
    for (const c of list) { try { await pc.addIceCandidate(c); } catch { /* 古い候補 */ } }
  }

  /** TURN だけを通す縛りにして、もう 1 回やり直す（出す側だけが restartIce） */
  function relayOnly(p, pc) {
    p.restarted = true;
    p.relayed = true;
    p.policy = 'relay';
    p.conn = 'connecting';
    try { pc.setConfiguration({ ...config(), iceTransportPolicy: 'relay' }); } catch { /* 古い実装 */ }
    if (p.offerer) pc.restartIce();
  }

  /** 今つながっている道が TURN を通っているか（選ばれた候補の組の、手元の候補が relay）。測れなければ false */
  async function usesRelay(pc) {
    try {
      const stats = await pc.getStats();
      const byId = new Map();
      let pairId = null;
      stats.forEach((s) => { byId.set(s.id, s); if (s.type === 'transport' && s.selectedCandidatePairId) pairId = s.selectedCandidatePairId; });
      let pair = pairId ? byId.get(pairId) : null;
      if (!pair) stats.forEach((s) => { if (!pair && s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
      return byId.get(pair?.localCandidateId)?.candidateType === 'relay';
    } catch { return false; }
  }

  /** ホストが配った TURN の鍵を使う。今の接続にも入れる（次の候補集めから効く）。形が悪ければ捨てて今のまま */
  function applyIce(got) {
    const next = parseIce(got);
    if (!next) return;
    const renewed = next.expiresAt !== iceExpiresAt;
    ice = next.iceServers;
    iceExpiresAt = next.expiresAt;
    for (const p of peers.values()) {
      if (!p.pc) continue;
      try { p.pc.setConfiguration({ ...config(), iceTransportPolicy: p.policy }); } catch { /* 古い実装・閉じた接続 */ }
    }
    // setConfiguration だけでは、今の TURN の割り当て（古い鍵。期限で切れる）は替わらない。
    // ほかの人にも新しい鍵が届く（席の延長 2 回分）のを待ってから、TURN を通る接続と「つながらない」相手をやり直す（renew）
    if (renewed) iceRenewAt = now() + 2 * renewMs;
  }

  /** 新しい鍵でやり直す。TURN を通る接続は restartIce（出す側だけ）、「つながらない」相手は relay でもう 1 回 */
  async function renewRelays() {
    for (const p of [...peers.values()]) {
      const pc = p.pc;
      if (!pc) continue;
      if (p.conn === 'lost') {
        if (hasTurn()) relayOnly(p, pc);
        continue;
      }
      if (!p.offerer) continue;
      if (p.policy === 'relay' || await usesRelay(pc)) {
        if (p.pc === pc && state === 'live') pc.restartIce();
      }
    }
    emit();
  }

  /** 席を延ばす・状態を変える（call.state）。違う鍵が返ったら使う */
  async function stateCall() {
    const got = await request('call.state', { media: { ...media }, iceExpiresAt });
    if (got?.ice) applyIce(got.ice);
    return got;
  }

  // ---------------------------------------------------------------- 合図
  function onFrame(frame) {
    const ev = frame?.kind === 'event' ? frame.event : null;
    if (!ev || ev.type !== 'call' || ev.channelId !== channelId) return;
    if (state !== 'live' && state !== 'joining') return;
    const from = ev.from;
    switch (ev.signal) {
      case 'joined':
        if (ev.peer?.id && ev.peer.id !== self) { peerRecord(ev.peer); emit(); }
        break;
      case 'left':
        if ('sharing' in ev) sharing = ev.sharing ?? null;
        if (from === self) {
          if (ev.reason === 'removed') end('CALL_NOT_MEMBER');
          else void rejoin();
        } else {
          const p = peers.get(from);
          if (p) closePeer(p);
          emit();
        }
        break;
      case 'state': {
        const p = peers.get(from);
        if (p) p.media = { ...p.media, ...ev.media };
        if ('sharing' in ev) sharing = ev.sharing ?? null;
        emit();
        break;
      }
      case 'offer': void onOffer(from, ev.sdp); break;
      case 'answer': void onAnswer(from, ev.sdp); break;
      case 'ice': if (ev.candidate) void onIce(from, ev.candidate); break;
      default: break;
    }
  }

  // ---------------------------------------------------------------- 入る・出る
  /**
   * マイクを開く。want は開き終えたときにまだ居るはずの状態（join は joining、setAudio は live）。
   * 待つ間に出た・閉じた（state が違う）か、ほかの呼び出しが先に開いていたら、取れたマイクはすぐ止め、声の大きさも測らない
   */
  async function openMic(want) {
    let got;
    try {
      got = await getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      notice = 'mic';
      return false;
    }
    const track = got.getAudioTracks()[0] ?? null;
    if (state !== want || local.audio) {
      for (const tr of got.getTracks?.() ?? [track]) { try { tr?.stop(); } catch { /* 止め済み */ } }
      return state === want && Boolean(local.audio);
    }
    local.audio = track;
    level = track && selfLevel ? selfLevel(track) : null;
    return Boolean(track);
  }

  function welcome(got) {
    channelId = got.channelId ?? channelId;
    self = got.self;
    sharing = got.sharing ?? null;
    max = got.max ?? max;
    renewMs = got.renewMs ?? renewMs;
    // 鍵は接続を作る前に（作った後の setConfiguration を待たずに、初めから TURN の候補も集める）
    if (got.ice) applyIce(got.ice);
    for (const p of [...peers.values()]) closePeer(p);
    for (const info of got.peers ?? []) createPc(peerRecord(info), true);
    iceRenewAt = 0;   // 接続は今の鍵で作り直した
  }

  async function join({ audio = true, camera = false } = {}) {
    if (state !== 'idle') return state === 'live';
    state = 'joining';
    error = null;
    notice = null;
    emit();
    unsubscribe = link.subscribe(onFrame);
    const mic = audio ? await openMic('joining') : false;
    if (local.audio) local.audio.enabled = mic;
    media.audio = mic;
    if (state !== 'joining') return false;   // 待つ間に閉じた
    let got;
    try {
      got = await request('call.join', { media: { audio: media.audio, camera: false } });
    } catch (err) {
      end(err?.code ?? 'CALL_FAILED');
      return false;
    }
    if (state !== 'joining') { request('call.leave').catch(() => {}); return false; }
    state = 'live';
    startedAt = got.startedAt ?? now();
    welcome(got);
    renewTimer = every(() => { void renew(); }, renewMs);   // wait: 席の延長（ホストの席は seatMs で切れる）
    levelTimer = every(() => { void sampleLevels(); }, LEVEL_MS);   // wait: 話している印を見る間隔
    if (camera) await setCamera(true);
    emit();
    return true;
  }

  async function renew() {
    if (state !== 'live' || rejoining) return;
    try {
      const got = await stateCall();
      if (got && 'sharing' in got) sharing = got.sharing ?? null;
    } catch (err) {
      if (err?.code === 'CALL_NOT_JOINED') void rejoin();
      else if (['CALL_NOT_MEMBER', 'CALL_ENDED', 'CALL_UPDATE_REQUIRED'].includes(err?.code)) end(err.code);
    }
    if (iceRenewAt && now() >= iceRenewAt && state === 'live' && !rejoining) {
      iceRenewAt = 0;
      await renewRelays();
    }
  }

  /** 席が切れた・つなぎ直した。同じ部屋へ入り直し、全員とつなぎ直す（共有は外れる） */
  function rejoin() {
    if (state !== 'live') return Promise.resolve();
    rejoining ??= (async () => {
      if (local.screen) stopScreenTrack();
      try {
        const got = await request('call.join', { media: { ...media } });
        if (state === 'live') welcome(got);
      } catch (err) {
        if (['CALL_FULL', 'CALL_NOT_MEMBER', 'CALL_ENDED', 'CALL_UPDATE_REQUIRED'].includes(err?.code)) end(err.code);
      } finally {
        rejoining = null;
        emit();
      }
    })();
    return rejoining;
  }

  function stopLocal() {
    for (const slot of SLOTS) { try { local[slot]?.stop(); } catch { /* 止め済み */ } local[slot] = null; }
    level = null;
  }

  function end(code = null) {
    if (state === 'ended') return;
    state = 'ended';
    error = code;
    if (renewTimer) stopEvery(renewTimer);
    if (levelTimer) stopEvery(levelTimer);
    renewTimer = levelTimer = null;
    unsubscribe?.();
    unsubscribe = null;
    for (const p of [...peers.values()]) closePeer(p);
    stopLocal();
    Object.assign(media, NO_MEDIA);
    sharing = null;
    emit();
  }

  async function leave() {
    const wasIn = state === 'live' || state === 'joining';
    end(null);
    if (wasIn) await request('call.leave').catch(() => {});
  }

  // ---------------------------------------------------------------- 声・カメラ・共有
  function pushState() {
    for (const p of peers.values()) applyTracks(p);
    emit();
    return stateCall();
  }

  async function setAudio(on) {
    if (state !== 'live') return;
    if (on && !local.audio && !(await openMic('live'))) { emit(); return; }
    if (local.audio) local.audio.enabled = on;
    media.audio = Boolean(on && local.audio);
    if (media.audio) notice = notice === 'mic' ? null : notice;
    await pushState().catch(() => {});
  }

  async function setCamera(on) {
    if (state !== 'live') return;
    if (on && !local.camera) {
      try {
        // facingMode: スマホは内側（自分を映す側）のカメラ。向きの無い PC のカメラは、ideal なので外れない
        const got = await getUserMedia({ video: { width: { ideal: CAMERA.width }, height: { ideal: CAMERA.height }, frameRate: { max: CAMERA.frameRate }, facingMode: { ideal: 'user' } } });
        local.camera = got.getVideoTracks()[0] ?? null;
      } catch {
        notice = 'camera';
        emit();
        return;
      }
      if (state !== 'live') { stopLocal(); return; }
    }
    if (!on && local.camera) { try { local.camera.stop(); } catch { /* 止め済み */ } local.camera = null; }
    media.camera = Boolean(local.camera);
    if (media.camera && notice === 'camera') notice = null;
    await pushState().catch(() => {});
  }

  function stopScreenTrack() {
    if (local.screen) { local.screen.onended = null; try { local.screen.stop(); } catch { /* 止め済み */ } }
    local.screen = null;
    media.screen = false;
  }

  /** 画面共有を始める。prepare は席を取った後・getDisplayMedia の前に呼ぶ（デスクトップの選んだ画面を構える） */
  async function startShare(prepare = async () => true) {
    if (state !== 'live' || local.screen || !getDisplayMedia) return false;
    if (sharing && sharing !== self) { notice = 'shareBusy'; emit(); return false; }
    media.screen = true;
    try {
      const got = await stateCall();
      sharing = got?.sharing ?? self;
    } catch (err) {
      media.screen = false;
      notice = err?.code === 'CALL_SHARE_BUSY' ? 'shareBusy' : 'share';
      emit();
      return false;
    }
    let track = null;
    try {
      if (await prepare()) {
        const got = await getDisplayMedia({ video: true, audio: false });
        track = got.getVideoTracks()[0] ?? null;
      }
    } catch { track = null; }
    if (!track || state !== 'live') {
      try { track?.stop(); } catch { /* 止め済み */ }
      media.screen = false;
      if (sharing === self) sharing = null;
      if (state === 'live') { notice = track ? null : 'share'; await pushState().catch(() => {}); }
      return false;
    }
    try { track.contentHint = 'detail'; } catch { /* 古い実装 */ }
    track.onended = () => { void stopShare(); };
    local.screen = track;
    notice = null;
    await pushState().catch(() => {});
    return true;
  }

  async function stopShare() {
    if (!local.screen && !media.screen) return;
    stopScreenTrack();
    if (sharing === self) sharing = null;
    if (state === 'live') await pushState().catch(() => {});
  }

  // ---------------------------------------------------------------- 話している印
  async function sampleLevels() {
    if (state !== 'live') return;
    let moved = false;
    for (const p of peers.values()) {
      const receiver = p.pc?.getTransceivers?.()[0]?.receiver;
      let lv = 0;
      try { lv = receiver?.getSynchronizationSources?.()[0]?.audioLevel ?? 0; } catch { lv = 0; }
      const talking = Boolean(p.media.audio) && lv >= TALK_LEVEL;
      if (talking !== p.talking) { p.talking = talking; moved = true; }
    }
    const mine = Boolean(media.audio) && (level?.() ?? 0) >= TALK_LEVEL;
    if (mine !== selfTalking) { selfTalking = mine; moved = true; }
    if (moved) emit();
  }

  // ---------------------------------------------------------------- 外から見る形
  function snapshot() {
    return {
      channelId, state, self, startedAt, error, notice, sharing, max,
      media: { ...media },
      local: { ...local },
      talking: selfTalking,
      peers: [...peers.values()].map((p) => ({
        id: p.id, uid: p.uid, media: { ...p.media }, conn: p.conn, talking: p.talking, streams: { ...p.streams },
      })),
    };
  }

  return {
    join, leave, setAudio, setCamera, startShare, stopShare, snapshot, rejoin,
    // 連番が飛んだときも、つながっている相手との接続は保つ。
    reconcile(current) {
      if (state !== 'live') return;
      sharing = current.sharing;
      for (const p of peers.values()) {
        if (!current.peers.some(info => info.id === p.id)) closePeer(p);
      }
      for (const info of current.peers) {
        const p = peerRecord(info);
        if (!p.pc) createPc(p, true);
      }
      emit();
    },
    get state() { return state; },
    get channelId() { return channelId; },
    /** 試験用: 合図を直に渡す */
    onFrame,
  };
}
