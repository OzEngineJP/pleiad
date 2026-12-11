// チャンネルの通話（C2）の組み立て。中身は engine.mjs、描くのは web/ui/channels/ChannelCall.tsx（docs/design-system.md「チャンネルの通話」）。
//   入る口      チャンネルの頭の電話（チャットの通話と同じ部品）と、流れの先頭の「今の通話」の行。
//   脇          行の右端に電話と人数（call.rooms を ROOMS_MS ごとに読む）。入っている間は脇の下に札（どのチャンネルを見ていても出る）。
//   背景        チャットの通話と同じオーロラ（createGlow・data-vc-glow）。見ているチャンネルの通話に入っている間だけ出す。
//   1 つだけ    入れる通話は同時に 1 つ。別のチャンネルの通話に入ると、前の通話を出る。
//   ホスト      合図も op も、そのチャンネルのホストの口（hostConnections.hostConnection(hostId)）だけへ送る。
//               ほかのホストの面から開いたチャンネルの通話は、手元の PC へは届かない（docs/decisions/single-screen-multi-host.md）。
//   共有        デスクトップだけ（plyDesktop.callShare）。自前の画面選びで選んでから席を取り、選んだ画面を getDisplayMedia で受ける。
//               スマホのアプリには callShare が無いので出ない。
//   カメラ      入るときは声だけ。カメラはボタンを押したときだけ（engine.mjs の setCamera。360p・0.5 Mbps まで）。
//               スマホのアプリは、殻が映像の要求に応える版（plyRemote.call >= 2）だけ。古いアプリは声と見るだけにして、
//               押したらカメラを求めずにアプリの更新を知らせる（web/remote-shell.mjs の shellAllowsCallCamera）。
//   声          入れたら、手元のホストの通話だけ自分の声をホストへ送り（書き起こし）、bot の声を鳴らす（voice-uplink.mjs）。
//               口は host.voice.callLink()（web/voice/index.mjs）。チャットの通話をしていたら、そちらを終える（マイクは 1 つの通話だけ）。
//               逆に、入っている間にチャットの通話を始めたら（host.voice.onStart）、このチャンネルの通話を出る（声の口も閉じる）。
import { createCallEngine } from './engine.mjs';
import { startCallUplink } from './voice-uplink.mjs';
import { createGlow } from '../voice/view.mjs';
import { callMark, createChannelCallView } from '../generated/react.mjs';
import { t } from '../i18n.mjs';
import { notify } from '../file-actions.mjs';
import { shellAllowsCallCamera } from '../remote-shell.mjs';

/** 脇の印（今の通話の人数）を読み直す間隔 */
export const ROOMS_MS = 5000;
/** 経った時間の表示を進める間隔 */
export const CLOCK_MS = 1000;
/** call.rooms を受けない（古い）ホストに、もう一度聞くまでの間 */
export const SKIP_MS = 60_000;

/** 経った秒を m:ss に（チャットの通話と同じ形） */
export const fmtTime = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

const roomKey = (hostId, channelId) => `${hostId || 'local'}\u0000${channelId}`;
/** 脇の一覧の鍵（web/side.mjs の dirKey と同じ形） */
const sideKey = (hostId, channelId) => (hostId && hostId !== 'local' ? `${hostId}\u0000${channelId}` : channelId);

/** 自分の声の大きさ（0〜1 の RMS）。AudioContext が無ければ測らない */
function createLevelMeter(Ctx, Stream) {
  const contexts = new Set();
  return {
    open(track) {
      if (typeof Ctx !== 'function') return null;
      try {
        const ctx = new Ctx();
        contexts.add(ctx);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(new Stream([track])).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        return () => {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          return Math.sqrt(sum / buf.length);
        };
      } catch { return null; }
    },
    closeAll() {
      for (const ctx of contexts) ctx.close?.().catch?.(() => {});
      contexts.clear();
    },
  };
}

/**
 * @param {object} host web/channels/index.mjs の host（hostConnections・invokeOn・navigate・side）
 * @param {object} [deps] 試験用の差し替え
 */
export function createChannelCall(host, deps = {}) {
  const media = globalThis.navigator?.mediaDevices;
  const env = {
    RTCPeerConnection: globalThis.RTCPeerConnection,
    MediaStream: globalThis.MediaStream,
    AudioContext: globalThis.AudioContext,
    getUserMedia: media?.getUserMedia ? (c) => media.getUserMedia(c) : null,
    getDisplayMedia: media?.getDisplayMedia ? (c) => media.getDisplayMedia(c) : null,
    desktop: globalThis.plyDesktop?.callShare ?? null,
    /** この窓でカメラを求めてよいか（古いスマホのアプリは false） */
    camera: shellAllowsCallCamera(),
    iceServers: () => [],   // 初めは空。TURN の鍵は、入るとホストが call.join・call.state の返りで配る（engine.mjs の applyIce）
    now: () => Date.now(),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    notify,
    ...deps,
  };
  const supported = typeof env.RTCPeerConnection === 'function' && typeof env.getUserMedia === 'function';
  const canShare = Boolean(env.desktop?.sources && env.desktop?.arm && env.getDisplayMedia);
  const view = createChannelCallView(host.side?.callCardHost?.() ?? null);
  const meter = createLevelMeter(env.AudioContext, env.MediaStream);

  let viewing = null;          // 見ているチャンネル { hostId, channelId, channel }
  let active = null;           // 入っている通話 { engine, hostId, channelId, name, notice, shareName, voice }
  let rooms = new Map();       // roomKey -> { count, sharing, joined }
  const skip = new Map();      // call.rooms を受けなかったホスト -> もう一度聞く時刻
  let picker = null;           // 共有の画面選び { sources, resolve }
  let roomsTimer = null;
  let clockTimer = null;
  let polling = false;
  let disposed = false;
  const roots = new Map();     // オーロラを出す面（流れの root）→ 足したオーロラの要素（dispose で外す）
  const streams = new WeakMap();   // 自分のカメラの track -> MediaStream（描くたびに作ると映像が止まる）

  // ---------------------------------------------------------------- ホストの口
  function link(hostId) {
    if (deps.link) return deps.link(hostId);
    const conn = host.hostConnections?.hostConnection?.(hostId || 'local') ?? null;
    return {
      request: (op, args) => (conn ? conn.request(op, args) : host.invokeOn(hostId, op, args)),
      subscribe: (fn) => (conn ? conn.subscribe(fn) : () => {}),
    };
  }

  // ---------------------------------------------------------------- 入る・出る
  const same = (a, b) => Boolean(a && b) && (a.hostId || 'local') === (b.hostId || 'local') && a.channelId === b.channelId;
  const inViewing = () => Boolean(active && same(active, viewing) && ['joining', 'live'].includes(active.engine.state));

  async function join(target, { camera = false } = {}) {
    if (!supported || !target) return false;
    if (active && same(active, target)) return true;
    if (active) await leave();
    const hostId = target.hostId || 'local';
    const engine = createCallEngine({
      link: link(hostId), channelId: target.channelId,
      RTCPeerConnection: env.RTCPeerConnection, MediaStream: env.MediaStream,
      getUserMedia: env.getUserMedia, getDisplayMedia: env.getDisplayMedia, iceServers: env.iceServers(hostId),
      selfLevel: (track) => meter.open(track),
      onChange: () => changed(engine),
      now: env.now, setInterval: env.setInterval, clearInterval: env.clearInterval,
    });
    active = { engine, hostId, channelId: target.channelId, name: target.channel?.name ?? '', notice: null, shareName: '', voice: null };
    clockTimer = env.setInterval(() => paint(), CLOCK_MS);   // wait: 経った時間の表示を進める
    paint();
    const ok = await engine.join({ audio: true, camera: camera && env.camera });
    if (ok && active?.engine === engine) { startVoice(active); void tellKept(hostId, target.channelId, engine); }
    void pollRooms();
    return ok;
  }

  /** 入ったときの 1 行: 書き起こしがどこに残るか（組織が止めていれば、スレッドだけ。core/call/records.mjs） */
  async function tellKept(hostId, channelId, engine) {
    const policy = await link(hostId).request('call.pagesPolicy', { channelId }).catch(() => null);
    if (active?.engine !== engine) return;
    env.notify(policy && policy.keep === false ? t('channels:call.keptThreadOnly') : t('channels:call.kept'));
  }

  /** 自分の声をホストへ（書き起こし）・bot の声を鳴らす。手元のホストの通話で、通話の声の口があるときだけ */
  function startVoice(call) {
    if (call.voice || call.hostId !== 'local') return;
    const got = host.voice?.callLink?.() ?? null;
    if (!got?.token) return;
    host.voice?.endCall?.();
    const snap = call.engine.snapshot();
    if (!snap.self) return;
    call.voice = (deps.startCallUplink ?? startCallUplink)({
      token: got.token, channelId: call.channelId, peer: snap.self, track: snap.local.audio ?? null, muted: !snap.media.audio,
      notify: env.notify, onChange: () => { if (active === call) paint(); },
    });
  }

  async function leave() {
    const call = active;
    if (!call) return;
    closeActive();
    await call.engine.leave();
    void pollRooms();
  }

  function closeActive() {
    if (clockTimer) env.clearInterval(clockTimer);
    clockTimer = null;
    meter.closeAll();
    cancelPicker();
    active?.voice?.stop();
    active = null;
    paint();
  }

  /** engine の状態が動いた。終わった・知らせたいことがあれば知らせる */
  function changed(engine) {
    if (!active || active.engine !== engine) return;
    const snap = engine.snapshot();
    if (snap.state === 'ended') {
      const code = snap.error;
      closeActive();
      if (code) env.notify(errorText(code, snap.max));
      void pollRooms();
      return;
    }
    active.voice?.sync({ track: snap.local.audio ?? null, muted: !snap.media.audio });
    if (snap.notice !== active.notice) {
      active.notice = snap.notice;
      // i18n-dynamic: channels:call.notice.
      if (snap.notice) env.notify(t(`channels:call.notice.${snap.notice}`));
    }
    paint();
  }

  function errorText(code, max) {
    if (code === 'CALL_FULL') return t('channels:call.error.full', { max });
    if (code === 'CALL_NOT_MEMBER') return t('channels:call.error.removed');
    return t('channels:call.error.failed');
  }

  // ---------------------------------------------------------------- 共有
  function cancelPicker() {
    if (!picker) return;
    const { resolve } = picker;
    picker = null;
    resolve(null);
  }

  /** 自前の画面選びを開き、選んだもの（やめたら null）を返す */
  async function choose() {
    cancelPicker();
    const { promise, resolve } = Promise.withResolvers();
    const mine = { sources: null, resolve };
    picker = mine;
    paint();
    env.desktop.sources().then((list) => {
      if (picker !== mine) return;
      mine.sources = Array.isArray(list) ? list : [];
      paint();
    }, () => {
      if (picker !== mine) return;
      picker = null;
      resolve(null);
      env.notify(t('channels:call.notice.share'));
    });
    const got = await promise;
    if (picker === mine) picker = null;
    paint();
    return got;
  }

  async function toggleShare() {
    const call = active;
    if (!call || !canShare) return;
    const snap = call.engine.snapshot();
    if (snap.media.screen) { await call.engine.stopShare(); return; }
    const pick = await choose();
    if (!pick || active !== call) return;
    call.shareName = pick.name ?? '';
    await call.engine.startShare(() => env.desktop.arm(pick.id));
  }

  // ---------------------------------------------------------------- カメラ
  /** カメラを押した。古いスマホのアプリでは、オンにする代わりにアプリの更新を知らせる（オフにするのはいつでも通す） */
  function toggleCamera() {
    const call = active;
    if (!call) return;
    const on = !call.engine.snapshot().media.camera;
    if (on && !env.camera) { env.notify(t('channels:call.notice.cameraUpdate')); return; }
    void call.engine.setCamera(on);
  }

  // ---------------------------------------------------------------- 脇の印
  async function pollRooms() {
    if (polling || disposed) return;
    polling = true;
    try {
      const hosts = [...new Set(['local', ...(host.hostConnections?.openHosts?.() ?? [])])];
      const next = new Map();
      await Promise.all(hosts.map(async (hostId) => {
        const state = host.hostConnections?.hostStateIfOpen?.(hostId);
        if (state !== undefined && state !== 'ready') return;
        if ((skip.get(hostId) ?? 0) > env.now()) return;
        try {
          const got = await link(hostId).request('call.rooms', {});
          for (const r of got?.rooms ?? []) {
            if (r?.channelId && r.count > 0) next.set(roomKey(hostId, r.channelId), { count: r.count, sharing: r.sharing ?? null, joined: Boolean(r.joined) });
          }
        } catch (e) {
          // 古いホスト・つながらない。しばらく聞かない（口がまだ張れていないだけ＝起動の直後は、次の回にまた聞く）
          if (e?.state !== 'connecting') skip.set(hostId, env.now() + SKIP_MS);
        }
      }));
      rooms = next;
    } finally { polling = false; }
    if (!disposed) paint();
  }

  function paintSide() {
    const marks = new Map();
    for (const [key, r] of rooms) {
      const [hostId, channelId] = key.split('\u0000');
      marks.set(sideKey(hostId, channelId), { count: r.count, joined: false });
    }
    if (active && active.engine.state === 'live') {
      const snap = active.engine.snapshot();
      marks.set(sideKey(active.hostId, active.channelId), { count: 1 + snap.peers.length, joined: true });
    }
    host.side?.setCalls?.(marks, callMark);
  }

  // ---------------------------------------------------------------- 描く
  function selfCamera(track) {
    if (!track) return null;
    let s = streams.get(track);
    if (!s) { s = new env.MediaStream([track]); streams.set(track, s); }
    return s;
  }

  function facesOf(snap) {
    const self = {
      id: snap.self ?? 'self', self: true, name: t('channels:call.you'), talking: snap.talking,
      muted: !snap.media.audio, camera: snap.media.camera ? selfCamera(snap.local.camera) : null, conn: 'connected',
    };
    const others = snap.peers.map((p) => ({
      id: p.id, self: false, uid: p.uid ?? undefined, name: t('channels:feed.unknownPerson'), talking: p.talking,
      muted: !p.media.audio, camera: p.media.camera ? p.streams.camera : null, conn: p.conn,
    }));
    return [self, ...others];
  }

  function screenOf(snap) {
    if (!snap.sharing) return null;
    if (snap.sharing === snap.self) {
      return snap.media.screen ? { stream: null, name: t('channels:call.you'), self: true, source: active?.shareName || t('channels:call.pickScreen') } : null;
    }
    const p = snap.peers.find((x) => x.id === snap.sharing);
    if (!p) return null;
    return { stream: p.media.screen ? p.streams.screen : null, name: t('channels:feed.unknownPerson'), self: false, source: '' };
  }

  function placeholders(count) {
    return Array.from({ length: count }, (_, i) => ({
      id: `p${i}`, self: false, name: t('channels:feed.unknownPerson'), talking: false, muted: false, camera: null, conn: 'connected',
    }));
  }

  function paint() {
    if (disposed) return;
    const snap = active ? active.engine.snapshot() : null;
    const time = snap?.startedAt ? fmtTime(Math.max(0, Math.floor((env.now() - snap.startedAt) / 1000))) : snap ? fmtTime(0) : '';
    const faces = snap ? facesOf(snap) : [];
    const here = inViewing();
    const room = viewing ? rooms.get(roomKey(viewing.hostId, viewing.channelId)) : null;
    const count = here ? faces.length : room?.count ?? 0;
    const toggle = () => { if (inViewing()) void leave(); else void join(viewing); };

    const head = viewing && supported ? { on: here, time: here ? time : '', onClick: toggle } : null;
    const row = viewing && supported && (here || count > 0)
      ? { joined: here, count, time: here ? time : '', faces: here ? faces : placeholders(count), onJoin: () => void join(viewing) }
      : null;
    const stage = here ? { faces, screen: screenOf(snap), onStopShare: () => void active?.engine.stopShare() } : null;
    const card = snap ? {
      channel: active.name, time, faces,
      audio: snap.peers.filter((p) => p.streams.audio).map((p) => ({ id: p.id, stream: p.streams.audio })),
      mic: snap.media.audio, camera: snap.media.camera, screen: snap.media.screen,
      canShare, shareBusy: Boolean(snap.sharing && snap.sharing !== snap.self),
      onMic: () => void active?.engine.setAudio(!active.engine.snapshot().media.audio),
      onCamera: () => toggleCamera(),
      onShare: () => void toggleShare(),
      onLeave: () => void leave(),
      onOpen: () => openChannel(),
    } : null;
    const pick = picker ? {
      sources: picker.sources,
      onPick: (source) => { const p = picker; picker = null; p?.resolve(source); },
      onCancel: () => cancelPicker(),
    } : null;
    view.render({ head, row, stage, card, picker: pick });

    // オーロラは入っている間だけ出し、誰か（自分か相手か bot の声）が話している間だけ通話モードと同じく強める（data-vc-cs=speaking）
    const talking = Boolean(snap && (snap.talking || snap.peers.some((p) => p.talking) || active?.voice?.speaking));
    for (const root of roots.keys()) {
      root.toggleAttribute('data-vc-call', here);
      if (here && talking) root.dataset.vcCs = 'speaking';
      else delete root.dataset.vcCs;
    }
    paintSide();
  }

  function openChannel() {
    if (!active) return;
    const { hostId, channelId } = active;
    host.navigate?.({ kind: 'channel', id: channelId, ...(hostId && hostId !== 'local' ? { hostId } : {}) });
  }

  function startPolling() {
    // 通話のできない画面（RTCPeerConnection・マイクの無い環境）は、脇の印も読まない
    if (roomsTimer || disposed || !supported) return;
    roomsTimer = env.setInterval(() => { if (!globalThis.document?.hidden) void pollRooms(); }, ROOMS_MS);   // wait: 脇の印（今の通話の人数）を読み直す
    void pollRooms();
  }

  startPolling();
  // チャットの通話を始めた: このチャンネルの通話を出る（入るときにチャットの通話を終えるのと対。マイクと声の口を 2 つの通話で持たない）
  const offChatStart = host.voice?.onStart?.(() => { if (active) void leave(); }) ?? null;

  return {
    /** 頭の電話の器（display:contents。feed.mjs の paintHead が頭に足す） */
    head: view.head,
    /** 流れの面に差し込む。今の通話の行と舞台は投稿の列の前、オーロラは面の背景 */
    attach(root, log) {
      log.before(view.block);
      if (!roots.has(root)) {
        root.setAttribute('data-vc-glow', '');
        const glow = createGlow();
        root.prepend(glow);
        roots.set(root, glow);
      }
      paint();
    },
    /** 見ているチャンネル（{ hostId, channelId, channel }。チャンネルでなければ null） */
    view(target) {
      const next = target && target.channelId ? { hostId: target.hostId || 'local', channelId: target.channelId, channel: target.channel ?? null } : null;
      const moved = !same(next, viewing);
      viewing = next;
      if (active && next && same(active, next) && next.channel?.name) active.name = next.channel.name;
      paint();
      if (moved && next) void pollRooms();
    },
    join: (target, o) => join(target, o),
    leave,
    /** 試験用 */
    get active() { return active; },
    get rooms() { return rooms; },
    pollRooms,
    dispose() {
      if (roomsTimer) env.clearInterval(roomsTimer);
      roomsTimer = null;
      offChatStart?.();
      void leave();
      disposed = true;
      // 足したオーロラと印を外す（面が残っても、通話の背景を置き去りにしない）
      for (const [root, glow] of roots) {
        glow.remove();
        root.removeAttribute('data-vc-glow');
        root.removeAttribute('data-vc-call');
        delete root.dataset.vcCs;
      }
      roots.clear();
    },
  };
}
