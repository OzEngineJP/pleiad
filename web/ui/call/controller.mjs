// メイン画面だけが席、機器、再生を持つ。表示窓には View だけを渡す。
import {
  Action, CALL_ERRORS, CALL_VERSION as version, CallEvent, VoiceHello, parseCallInput, parseCallOutput,
} from '../../../core/call/contract.mjs';
import { createCallEngine } from '../../call/engine.mjs';
import { createLink as createVoiceLink } from '../../voice/link.mjs';
import { startCallUplink } from '../../call/voice-uplink.mjs';
import { shellAllowsCallCamera } from '../../remote-shell.mjs';
import { t } from '../../i18n.mjs';
import { isOwnHost } from '../../host-ref.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const route = ({ room, guestRef }) => room ? { room } : { guestRef };
const address = target => ({
  version, ...route(target), ...(target.room && { channelId: target.room.channelId }),
  ...(target.callId && { callId: target.callId }),
});
const matches = (a, b) => a.callId === b.callId && a.guestRef === b.guestRef &&
  a.room?.kind === b.room?.kind && a.room?.channelId === b.room?.channelId &&
  a.room?.threadId === b.room?.threadId;

async function request(host, op, args = { version }) {
  const got = await host.link.request(op, parseCallInput(op, args));
  if (op === 'call.rooms' && got?.version !== version) fail('CALL_UPDATE_REQUIRED');
  return parseCallOutput(op, args, got);
}

function append(rows, row) {
  const prev = rows.get(row.id);
  if (prev === null || (prev?.phase === 'final' && !(prev.task && row.task)) || (prev && row.rev <= prev.rev)) return;
  // 手元で文を読み切った後に、それより短い途中行が届いても巻き戻さない。
  if (prev?.rev === 0 && !prev.task && prev.speaker.kind === 'bot' && row.phase === 'partial' && prev.text.startsWith(row.text)) return;
  // 取り消した発話は id だけ残し、遅れた途中行や再取得で復活させない。
  rows.set(row.id, row.phase === 'final' && row.text === '' && !row.task ? null : row);
}

function playAudio(stream) {
  const audio = new Audio();
  audio.srcObject = stream;
  void audio.play().catch(() => {});
  return () => { audio.pause(); audio.srcObject = null; };
}

// hostConnections は画面が持つ認証済みの接続。別ホストにはその接続専用の
// createVoiceLink がある場合だけ送る。手元のトークンは渡さない。
export function createCallController(host, deps = {}) {
  const listeners = new Set();
  const hosts = new Map();
  const results = new Map();
  let active = null;
  let disposed = false;

  function connect(requestedId) {
    if (disposed) fail('CALL_ENDED');
    const link = host.hostConnections.hostConnection(requestedId);
    if (!link) fail('CALL_NEEDS_CONNECTION');
    if (hosts.has(link)) return hosts.get(link);
    // 自分のホスト（この画面を配ったホスト）の接続は、音声経路をそのホストの口で持つ。
    const local = isOwnHost(requestedId);
    const hostId = requestedId;
    const h = { hostId, link, local, epoch: 0 };
    hosts.set(link, h);
    const listen = () => link.subscribe(frame => {
      if (h.offline || frame?.event?.type !== 'call') return;
      const parsed = CallEvent.safeParse(frame);
      if (!parsed.success) return;
      const ev = parsed.data.event;
      if (ev.hostInstance !== h.instance) return;
      if (ev.signal === 'roomsChanged') {
        void refresh(hostId).catch(() => {});
      } else if (ev.signal === 'ring' || ev.signal === 'ringClosed') {
        deps.onRing?.(hostId, ev);
      } else if (active?.host === h) {
        receive(active, ev);
      }
    });
    h.unsubscribe = listen();
    h.off = link.onState?.(state => {
      if (state !== 'ready') {
        h.epoch++;
        h.unsubscribe();
        h.offline = true;
        if (active?.host === h) stopVoice(active);
        return;
      }
      h.offline = false;
      h.unsubscribe();
      h.unsubscribe = listen();
      const s = active;
      void refresh(hostId).then(async info => {
        if (!info.available) return;
        if (s && active === s && s.host === h) await s.engine?.rejoin();
        deps.onPending?.(hostId, await request(h, 'call.pending'));
      }).catch(() => {});
    });
    return h;
  }

  // 一覧と着信は通話に入っていなくても購読する。旧版には入口を返さない。
  async function refresh(hostId) {
    const h = connect(hostId);
    const epoch = h.epoch;
    const order = h.order = (h.order ?? 0) + 1;
    let info;
    try {
      info = { available: true, ...await request(h, 'call.rooms') };
    } catch (err) {
      if (!['CALL_UPDATE_REQUIRED', 'INVALID'].includes(err.code)) throw err;
      info = { available: false, rooms: [], message: t('channels:call.updateRequired') };
    }
    if (disposed || epoch !== h.epoch) fail('CALL_NEEDS_CONNECTION');
    if (order < h.applied) return h.info;
    h.applied = order;
    h.info = info;
    if (active?.engine && active.host === h && h.instance !== info.hostInstance) void active.engine.leave();
    if (info.available && !h.instance && deps.onPending) {
      void request(h, 'call.pending').then(items => {
        if (!disposed && h.epoch === epoch) deps.onPending(hostId, items);
      }).catch(() => {});
    }
    h.instance = info.hostInstance;
    deps.onRooms?.(h.hostId, info);
    return info;
  }

  function stopVoice(s) {
    s.voice?.stop();
    s.voice = null;
  }

  function syncAudio(s, snap) {
    const mic = { track: snap.local.audio, muted: !snap.media.audio };
    if (!s.voice && !s.host.offline) {
      const { local } = s.host;
      const link = local ? host.voice?.callLink?.() : null;
      // 組織クラウドの通話は画面と同じ中継で開き、PC のトークンを渡さない。
      const cloud = local &&
        host.plusHost?.status?.tenant?.kind === 'organization' && host.plusHost.callVoiceSignal;
      const createLink = cloud ? options => createVoiceLink({ ...options, openChatVoiceSocket: host.plusHost.openChatVoiceSocket })
        : local ? null : s.host.link.createVoiceLink?.bind(s.host.link);
      if (link?.token || createLink) {
        const { target } = VoiceHello.parse({ t: 'hello', target: {
          kind: 'call', version, callId: s.ref.callId, peer: snap.self, ...route(s.ref),
        } });
        s.voice = (deps.startCallUplink ?? startCallUplink)({
          token: link?.token, target, ...mic, notify: deps.notify ?? (() => {}),
          onCaption(caption, { pending, cancelled }) {
            const row = { ...caption, rev: 0, phase: 'partial' };
            // 別の席が先に読み終えても、手元で再生中の行だけはこちらを優先する。
            s.preview = pending ? row : null;
            if (cancelled) {
              s.rows.set(row.id, row.text ? { ...row, phase: 'final', interrupted: true } : null);
            } else if (row.text && s.rows.get(row.id)?.phase !== 'final') {
              s.rows.set(row.id, row);
            }
            changed(s);
          },
          deps: createLink ? { createLink } : {},
        });
      }
    } else s.voice?.sync(mic);

    const streams = new Map(snap.peers.map(p => [p.id, p.streams.audio]));
    for (const [id, player] of s.players) {
      if (player.stream !== streams.get(id)) {
        player.stop();
        s.players.delete(id);
      }
    }
    for (const [id, stream] of streams) {
      if (stream && !s.players.has(id)) {
        s.players.set(id, { stream, stop: (deps.playAudio ?? playAudio)(stream) });
      }
    }
  }

  function changed(s) {
    if (active !== s) return;
    const snap = s.engine.snapshot();
    if (snap.state === 'ended') {
      active = null;
      stopVoice(s);
      for (const player of s.players.values()) player.stop();
      s.players.clear();
      s.rows.clear();
      deps.onEnd?.(s.host.hostId, s.ref?.callId, snap.error);
      return;
    }
    if (snap.state !== 'live' || s.joining) return;
    syncAudio(s, snap);
    const me = deps.self?.(s.host.hostId) ?? { uid: null, name: '', avatarVersion: null };
    const people = [me, ...s.live.peers.map(({ uid, name, avatarVersion }) => ({ uid, name, avatarVersion }))];
    const tiles = [{ ...snap, id: snap.self }, ...snap.peers].map(p => {
      const { uid, name, avatarVersion } = s.live.peers.find(peer => peer.id === p.id) ?? me;
      return { id: p.id, uid, name, avatarVersion, media: p.media, talking: p.talking,
        streamKey: p.media.camera || p.media.screen ? p.id : null };
    });
    const member = !s.ref.guestRef;
    const { transcription, bots, rings } = s.live;
    const chat = member ? s.conversation ?? deps.conversation?.(s.host.hostId, s.live.chat) : null;
    const view = {
      callId: s.ref.callId, revision: ++s.revision, mode: s.mode, startedAt: s.live.startedAt,
      self: snap.self, tiles, sharing: snap.sharing, people, transcription, bots, rings,
      rows: [...s.rows.values()].map(row => s.preview && row?.id === s.preview.id ? s.preview : row)
        .filter(row => row && (row !== s.preview || row.text)), tab: s.tab,
      permissions: { chat: member, invite: member, bots: member },
      label: chat?.label ?? '', chatRows: chat?.chatRows ?? [],
      candidates: chat?.candidates ?? [], botChoices: chat?.botChoices ?? [],
    };
    if (!s.voice && transcription.status !== 'off') {
      view.transcription = { ...transcription, status: 'partial', reason: 'CALL_NEEDS_CONNECTION' };
    }
    s.view = view;
    for (const listener of listeners) listener(view);
  }

  function loadConversation(s, initial) {
    if (!s?.live || s.ref.guestRef || !deps.readChat) return;
    const at = s.host.hostId;
    const data = s.conversation ??= {};
    const read = s.read = {};
    void deps.readChat(at, s.live.chat).then(rows => {
      if (active !== s || read !== s.read) return;
      data.chatRows = rows;
      changed(s);
    }).catch(() => {});
    if (!initial) return;
    void Promise.resolve(deps.label(at, s.ref.room)).then(label => {
      if (active === s) { data.label = label; changed(s); }
    }).catch(() => {});
    void request(s.host, 'call.candidates', { ...s.ref, query: '' }).then(({ people }) => {
      if (active !== s) return;
      data.candidates = people;
      changed(s);
    }).catch(() => {});
    void request(s.host, 'call.bot.list', s.ref).then(({ bots }) => {
      if (active !== s) return;
      data.botChoices = bots;
      changed(s);
    }).catch(() => {});
  }

  async function recover(s) {
    const live = s.live;
    if (s.recovering === live) return;
    s.recovering = live;
    try {
      const got = await request(s.host, 'call.snapshot', { ...s.ref, afterSeq: live.seq });
      if (active !== s || live !== s.live || got.seq < live.seq) return;
      const { rows, ...current } = got;
      Object.assign(live, current);
      for (const row of rows) append(s.rows, row);
      s.engine.reconcile(got);
    } catch (err) {
      if (active === s && live === s.live && ['CALL_ENDED', 'CALL_NOT_MEMBER'].includes(err.code)) {
        void s.engine.leave();
      }
    } finally {
      if (s.recovering === live) {
        s.recovering = null;
        const backlog = s.backlog.splice(0);
        if (active === s && live === s.live) {
          for (const ev of backlog) if (ev.seq === live.seq + 1) receive(s, ev);
        }
      }
    }
  }

  function receive(s, ev) {
    if (s.joining || !s.ref) { s.queue.push(ev); return; }
    if (!matches(s.ref, ev)) return;
    const live = s.live;
    if ('seq' in ev) {
      if (ev.seq <= live.seq) return;
      if (ev.seq > live.seq + 1) {
        void recover(s);
        if (ev.signal === 'transcript') { append(s.rows, ev.row); changed(s); }
        if (ev.signal !== 'left' || ev.from !== live.self) {
          s.backlog.push(ev);
          return;
        }
      }
      live.seq = ev.seq;
    }
    switch (ev.signal) {
      case 'transcript': append(s.rows, ev.row); break;
      case 'transcription': live.transcription = ev.transcription; break;
      case 'ringState': live.rings = ev.rings; break;
      case 'botState': live.bots = ev.bots; break;
      default:
        if (ev.signal === 'joined' && ev.peer.id !== live.self) live.peers.push(ev.peer);
        if (ev.signal === 'left') live.peers = live.peers.filter(p => p.id !== ev.from);
        s.forward({ kind: 'event', event: { ...ev, channelId: s.ref.channelId } });
        return;
    }
    changed(s);
  }

  // 既存の機器・直接接続の処理に、今回の席だけを操作できる口を渡す。
  function engineLink(s, initial) {
    return {
      subscribe(fn) { s.forward = fn; return () => { s.forward = null; }; },
      async request(op, { channelId, ...args }) {
        if (op === 'call.leave') {
          if (!s.ref || s.joining) return;
          return request(s.host, op, s.ref);
        }
        if (active !== s || s.host.instance !== s.instance) fail('CALL_ENDED');
        if (op !== 'call.join') {
          const live = s.live;
          const got = await request(s.host, op, { ...s.ref, ...args });
          if (active !== s || live !== s.live) fail('CALL_NEEDS_CONNECTION');
          return got;
        }
        const resume = Boolean(s.ref);
        // 遅れた入室の退出が、同じ接続で後から取った席を消さないよう順序を保つ。
        const release = Promise.withResolvers();
        s.host.releasing = release.promise;
        s.joining = true;
        stopVoice(s);
        try {
          const intent = resume ? { ...s.ref, intent: 'resume', requestId: crypto.randomUUID() } : initial;
          const got = await request(s.host, op, { ...intent, media: { screen: false, ...args.media } });
          const ref = address(got);
          if (active !== s || got.hostInstance !== s.instance) {
            await request(s.host, 'call.leave', ref).catch(() => {});
            fail('CALL_ENDED');
          }
          s.ref = ref;
          s.live = got;
          s.backlog.length = 0;
          if (resume) void recover(s);
          return got;
        } catch (err) {
          if (resume && err.code === 'CALL_NOT_JOINED') fail('CALL_ENDED');
          throw err;
        } finally {
          s.joining = false;
          release.resolve();
          s.host.releasing = null;
        }
      },
    };
  }

  async function pending(h, ringId) {
    const { rings, serverNow } = await request(h, 'call.pending');
    const ring = rings.find(r => r.ringId === ringId);
    if (!ring) fail('CALL_RING_CLOSED');
    if (ring.expiresAt <= serverNow) fail('CALL_RING_EXPIRED');
    return address(ring);
  }

  async function enter({ action, value, requestId }) {
    if (active) fail('INVALID');
    const h = connect(value.hostId);
    const s = { host: h, rows: new Map(), players: new Map(), queue: [], backlog: [],
      revision: 0, mode: 'full', tab: globalThis.matchMedia?.('(max-width: 700px)').matches ? null : 'transcript' };
    active = s;
    try {
      if (h.releasing) await h.releasing;
      if (active !== s) fail('CALL_ENDED');
      const info = await refresh(value.hostId);
      if (!info.available) fail('CALL_UPDATE_REQUIRED');
      s.instance = info.hostInstance;
      const target = action === 'accept'
        ? { ...await pending(h, value.ringId), ringId: value.ringId } : address(value);
      if (active !== s || h.instance !== s.instance) fail('CALL_ENDED');
      host.voice?.endCall?.();
      const devices = globalThis.navigator?.mediaDevices;
      s.engine = createCallEngine({
        RTCPeerConnection: globalThis.RTCPeerConnection,
        getUserMedia: c => devices.getUserMedia(c),
        getDisplayMedia: devices?.getDisplayMedia?.bind(devices),
        ...deps.media, channelId: target.channelId,
        link: engineLink(s, { ...target, intent: action, requestId }),
        onChange() {
          changed(s);
          if (s.engine.state === 'live' && !s.joining) {
            for (const ev of s.queue.splice(0)) if (active === s) receive(s, ev);
          }
        },
      });
      if (!await s.engine.join() || active !== s) fail(s.engine.snapshot().error ?? 'CALL_ENDED');
      loadConversation(s, true);
    } catch (err) {
      if (active === s) {
        if (s.engine) await s.engine.leave();
        else active = null;
      }
      throw err;
    }
  }

  async function run(input) {
    if (disposed) fail('CALL_ENDED');
    const { action, value, requestId } = input;
    if (['start', 'join', 'accept'].includes(action)) return enter(input);
    if (action === 'decline') {
      const h = connect(value.hostId);
      if (!(await refresh(value.hostId)).available) fail('CALL_UPDATE_REQUIRED');
      const ref = await pending(h, value.ringId);
      return request(h, 'call.decline', { ...ref, ringId: value.ringId, requestId });
    }
    const s = active;
    if (!s) fail('CALL_NOT_JOINED');
    if (action === 'leave') {
      if (!s.engine) { active = null; return; }
      return s.engine.leave();
    }
    if (s.engine?.state !== 'live') fail('CALL_NOT_JOINED');
    const h = s.host;
    if (s.ref.guestRef && (['retry', 'cancel', 'invite', 'botAdd', 'botRemove', 'chatSend', 'openChat', 'openTask'].includes(action)
      || (action === 'tab' && value === 'chat'))) fail('CALL_NOT_MEMBER');
    const args = { ...s.ref, requestId };
    switch (action) {
      case 'cancel':
        if (h.link !== host.hostConnections.hostConnection(value.hostId)) fail('INVALID');
        return request(h, 'call.cancel', { ...args, ringId: value.ringId });
      case 'retry':
      case 'invite': return request(h, 'call.invite', { ...args, uid: value });
      case 'botAdd':
      case 'botRemove': {
        const op = action === 'botAdd' ? 'call.bot.add' : 'call.bot.remove';
        const seq = s.live.seq;
        const got = await request(h, op, { ...args, botId: value });
        if (seq === s.live.seq) s.live.bots = got.bots;
        break;
      }
      case 'chatSend':
      case 'openChat':
        if (!deps[action]) fail('CALL_NEEDS_CONNECTION');
        return deps[action](h.hostId, s.live.chat, value, requestId);
      case 'openTask':
        if (!deps.openChat) fail('CALL_NEEDS_CONNECTION');
        return deps.openChat(h.hostId, value, null, requestId);
      case 'replySettings':
        deps.onClose?.(h.hostId, s.ref.callId);
        return deps.openReplySettings?.();
      case 'tab': s.tab = value; break;
      case 'close': deps.onClose?.(h.hostId, s.ref.callId); return;
      case 'restore':
      case 'minimize':
        s.mode = action === 'restore' ? 'full' : 'mini';
        deps.onMode?.(h.hostId, s.ref.callId, s.mode);
        break;
      default: {
        const key = { mic: 'audio', camera: 'camera', share: 'screen' }[action];
        if (action === 'share') deps.cancelShare?.();
        if (s.engine.snapshot().media[key] === value) return;
        if (action === 'mic') await s.engine.setAudio(value);
        if (action === 'camera') {
          if (value && !shellAllowsCallCamera()) {
            deps.notify?.(t('channels:call.notice.cameraUpdate'));
            return;
          }
          await s.engine.setCamera(value);
        }
        if (action === 'share') {
          if (value) await s.engine.startShare(deps.prepareShare);
          else await s.engine.stopShare();
        }
        const snap = s.engine.snapshot();
        if (active !== s) fail('CALL_ENDED');
        if (snap.media[key] !== value) fail(snap.notice === 'shareBusy' ? 'CALL_SHARE_BUSY' : 'INVALID');
        return;
      }
    }
    changed(s);
  }

  /** @type {import('../../call/contract').CallController['dispatch']} */
  function dispatch(input) {
    const requestId = input?.requestId;
    if (results.has(requestId)) return results.get(requestId);
    const result = Promise.resolve().then(() => run(Action.parse(input))).then(
      () => ({ requestId, ok: /** @type {const} */ (true) }),
      err => ({ requestId, ok: /** @type {const} */ (false), errorCode: CALL_ERRORS.safeParse(err?.code).data ?? 'INVALID' }),
    );
    results.set(requestId, result);
    return result;
  }

  return {
    refresh, dispatch,
    get hostId() { return active?.host.hostId; },
    refreshChat(at, channelId) {
      if (active?.host.hostId === at && active.live?.chat?.channelId === channelId) loadConversation(active, false);
    },
    subscribe(onView) {
      listeners.add(onView);
      if (active?.view) onView(active.view);
      return () => listeners.delete(onView);
    },
    media() { return active?.engine?.snapshot() ?? null; },
    async dispose() {
      disposed = true;
      listeners.clear();
      for (const h of hosts.values()) { h.unsubscribe(); h.off?.(); }
      hosts.clear();
      results.clear();
      await active?.engine?.leave();
      active = null;
    },
  };
}
